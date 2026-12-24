import { Op } from 'sequelize'
import { Agent, User, Property, Payment, Tenant, Unit } from '@models/index'
import { UserRole } from '@shared-types/auth.types'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { forgetActiveStatus } from '@middleware/authenticate'
import { QueryTypes } from 'sequelize'
import { sequelize, DB_SCHEMA } from '@config/db'

export class AdminService {

  /**
   * One query for the whole platform: this month's money, payouts, and the
   * counts that matter. Works the same with 10 agents or 10,000.
   */
  async platformSummary(month?: string): Promise<object> {
    const now = new Date()
    const [year, mon] = month ? month.split('-').map(Number) : [now.getFullYear(), now.getMonth() + 1]
    const S = `"${DB_SCHEMA}"`
    const [row] = await sequelize.query<Record<string, string | number>>(`
      SELECT
        (SELECT count(*) FROM ${S}.users WHERE role = 'agent') AS agents,
        (SELECT count(*) FROM ${S}.users WHERE role = 'agent' AND is_active) AS active_agents,
        (SELECT count(*) FROM ${S}.properties WHERE is_active) AS properties,
        (SELECT count(*) FROM ${S}.units) AS units,
        (SELECT count(*) FROM ${S}.units WHERE status = 'occupied') AS occupied,
        (SELECT count(*) FROM ${S}.tenants WHERE is_active) AS tenants,
        COALESCE(sum(p.gross_amount), 0) AS gross,
        COALESCE(sum(p.platform_fee), 0) AS fees,
        count(p.id) AS transactions,
        COALESCE(sum(p.agent_amount) FILTER (WHERE p.payout_status = 'sent'), 0) AS paid_out,
        (SELECT COALESCE(sum(platform_fee), 0) FROM ${S}.payments WHERE NOT is_voided) AS all_time_fees,
        (SELECT count(*) FROM ${S}.payments WHERE NOT is_voided AND payout_status IN ('failed', 'held')) AS payouts_attention,
        (SELECT count(*) FROM ${S}.payments WHERE NOT is_voided AND payout_status IN ('pending', 'processing', 'queued', 'batched')) AS payouts_in_flight,
        (SELECT count(*) FROM ${S}.suspense_payments WHERE status = 'open') AS unmatched
      FROM ${S}.payments p
      WHERE NOT p.is_voided AND p.month = :mon AND p.year = :year`,
      { replacements: { mon, year }, type: QueryTypes.SELECT })
    const n = (k: string) => Number(row?.[k] ?? 0)
    return {
      period: { month: mon, year },
      agents: { total: n('agents'), active: n('active_agents') },
      properties: { total: n('properties') },
      units: { total: n('units'), occupied: n('occupied'), vacant: n('units') - n('occupied') },
      tenants: { total: n('tenants') },
      financials: {
        monthly_gross: n('gross'),
        monthly_commission: n('fees'),
        all_time_commission: n('all_time_fees'),
        transaction_count: n('transactions'),
        paid_out: n('paid_out'),
      },
      payouts: { attention: n('payouts_attention'), in_flight: n('payouts_in_flight'), unmatched: n('unmatched') },
    }
  }

  /** Agents with this month's figures, newest first, searchable and paged. */
  async listAgents(month?: string, opts: { search?: string; page?: number; pageSize?: number } = {}): Promise<object[]> {
    const now = new Date()
    const [year, mon] = month ? month.split('-').map(Number) : [now.getFullYear(), now.getMonth() + 1]
    const S = `"${DB_SCHEMA}"`
    const pageSize = Math.min(Math.max(Number(opts.pageSize) || 200, 1), 500)
    const offset = (Math.max(Number(opts.page) || 1, 1) - 1) * pageSize
    const search = opts.search?.trim() ? `%${opts.search.trim()}%` : null
    const rows = await sequelize.query<Record<string, unknown>>(`
      SELECT u.id AS "userId", a.id AS "agentId", u.full_name AS "fullName", u.email, u.phone,
             a.business_name AS "businessName", a.payout_bank AS "payoutBank",
             (a.payout_paybill IS NOT NULL AND a.payout_account IS NOT NULL) AS "payoutReady",
             u.is_active AS "isActive", u.created_at AS "joinedAt",
             (SELECT count(*) FROM ${S}.properties p WHERE p.agent_id = a.id AND p.is_active)::int AS properties,
             COALESCE(m.transactions, 0)::int AS transactions,
             COALESCE(m.gross, 0)::bigint AS monthly_gross,
             COALESCE(m.fees, 0)::bigint AS monthly_commission
      FROM ${S}.users u
      JOIN ${S}.agents a ON a.user_id = u.id
      LEFT JOIN (
        SELECT agent_id, count(*) AS transactions, sum(gross_amount) AS gross, sum(platform_fee) AS fees
        FROM ${S}.payments WHERE NOT is_voided AND month = :mon AND year = :year GROUP BY agent_id
      ) m ON m.agent_id = a.id
      WHERE u.role = 'agent'
        AND (CAST(:search AS text) IS NULL OR u.full_name ILIKE :search OR u.email ILIKE :search OR u.phone ILIKE :search OR a.business_name ILIKE :search)
      ORDER BY u.created_at DESC
      LIMIT :limit OFFSET :offset`,
      { replacements: { mon, year, search, limit: pageSize, offset }, type: QueryTypes.SELECT })
    return rows.map(r => ({
      ...r,
      stats: {
        properties: Number(r.properties), transactions: Number(r.transactions),
        monthly_gross: Number(r.monthly_gross), monthly_commission: Number(r.monthly_commission),
      },
    }))
  }

  async agentCommission(agentId: string, month?: string): Promise<object> {
    const now = new Date()
    const [year, mon] = month
      ? month.split('-').map(Number)
      : [now.getFullYear(), now.getMonth() + 1]

    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)

    const user = agent.user as User

    const payments = await Payment.findAll({
      where: { agent_id: agentId, month: mon, year, is_voided: false },
      include: [
        { model: Property, as: 'property', attributes: ['id', 'name'] },
        { model: Unit, as: 'unit', attributes: ['id', 'unit_number'] },
        { model: Tenant, as: 'tenant', attributes: ['id', 'full_name'] },
      ],
      order: [['created_at', 'DESC']],
    })

    const totalGross = payments.reduce((s, p) => s + p.gross_amount, 0)
    const totalCommission = payments.reduce((s, p) => s + p.platform_fee, 0)

    return {
      agent: {
        id: agent.id,
        name: user?.full_name,
        email: user?.email,
        businessName: agent.business_name,
      },
      period: { month: mon, year },
      summary: { total_gross: totalGross, total_commission: totalCommission, transactions: payments.length },
      payments,
    }
  }

  async deactivateAgent(agentId: string): Promise<void> {
    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)
    const user = agent.user as User
    if (!user) throw new AppError('Agent user account not found', 404)
    await user.update({ is_active: false })
    forgetActiveStatus(user.id)
    logger.info(`Agent deactivated — agentId: ${agentId}, email: ${user.email}`)
  }

  async reactivateAgent(agentId: string): Promise<void> {
    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)
    const user = agent.user as User
    if (!user) throw new AppError('Agent user account not found', 404)
    await user.update({ is_active: true })
    forgetActiveStatus(user.id)
    logger.info(`Agent reactivated — agentId: ${agentId}, email: ${user.email}`)
  }

  async recentPayments(limit = 50): Promise<Payment[]> {
    return Payment.findAll({
      where: { is_voided: false },
      include: [
        { model: Agent, as: 'agent', attributes: ['id', 'business_name'] },
        { model: Property, as: 'property', attributes: ['id', 'name'] },
        { model: Unit, as: 'unit', attributes: ['id', 'unit_number'] },
        { model: Tenant, as: 'tenant', attributes: ['id', 'full_name', 'phone'] },
      ],
      order: [['created_at', 'DESC']],
      limit,
    })
  }

  /**
   * Deactivate agent with reason, admin who did it, and timestamp.
   */
  async deactivateAgentWithReason(
    adminId: string,
    agentId: string,
    reason: string
  ): Promise<void> {
    if (!reason?.trim()) throw new AppError('A reason is required to deactivate an agent', 400)

    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)

    const user = agent.user as User
    if (!user) throw new AppError('Agent user account not found', 404)
    if (!user.is_active) throw new AppError('Agent is already deactivated', 400)

    await user.update({
      is_active: false,
      deactivation_reason: reason.trim(),
      deactivated_by: adminId,
      deactivated_at: new Date(),
    })
    forgetActiveStatus(user.id)

    logger.info(
      `Agent deactivated — agentId: ${agentId}, email: ${user.email}, ` +
      `reason: ${reason}, by admin: ${adminId}`
    )
  }

  /**
   * Reactivate a deactivated agent — clears deactivation fields.
   */
  async reactivateAgentById(agentId: string): Promise<void> {
    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)

    const user = agent.user as User
    if (!user) throw new AppError('Agent user account not found', 404)

    await user.update({
      is_active: true,
      deactivation_reason: null,
      deactivated_by: null,
      deactivated_at: null,
    })
    forgetActiveStatus(user.id)

    logger.info(`Agent reactivated — agentId: ${agentId}, email: ${user.email}`)
  }

  /**
   * Reset an agent's password — admin sets a temporary password.
   */
  async resetAgentPassword(agentId: string, newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 8) {
      throw new AppError('New password must be at least 8 characters', 400)
    }

    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)

    const user = agent.user as User
    const bcrypt = require('bcrypt')
    const password_hash = await bcrypt.hash(newPassword, 12)
    // The agent must replace a password someone else chose, and old sign-ins end
    await user.update({ password_hash, must_change_password: true, token_version: (user.token_version ?? 0) + 1, failed_logins: 0, locked_until: null })
    forgetActiveStatus(user.id)

    logger.info(`Password reset by admin — agentId: ${agentId}, email: ${user.email}`)
  }

  /**
   * Get single agent profile with full details.
   */
  async getAgentProfile(agentId: string): Promise<object> {
    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)

    const user = agent.user as User

    const [properties, totalPayments, allTimeCommission] = await Promise.all([
      Property.findAll({
        where: { agent_id: agentId, is_active: true },
        include: [{ model: Unit, as: 'units', attributes: ['id', 'status'] }],
      }),
      Payment.count({ where: { agent_id: agentId, is_voided: false } }),
      Payment.sum('platform_fee', { where: { agent_id: agentId, is_voided: false } }),
    ])

    return {
      agent: {
        id: agent.id,
        fullName: user?.full_name,
        email: user?.email,
        phone: user?.phone,
        businessName: agent.business_name,
        officeLocation: agent.office_location,
        idNumber: agent.id_number,
        kraPin: agent.kra_pin,
        payout: { bank: agent.payout_bank, paybill: agent.payout_paybill, account: agent.payout_account, accountName: agent.payout_account_name },
        platformFeePercent: Number(agent.platform_fee_percent),
        isActive: user?.is_active,
        joinedAt: user?.created_at,
        lastLoginAt: (user as any)?.last_login_at,
        deactivationReason: (user as any)?.deactivation_reason,
        deactivatedAt: (user as any)?.deactivated_at,
      },
      stats: {
        totalProperties: properties.length,
        totalUnits: properties.reduce((s: number, p: any) => s + (p.units?.length ?? 0), 0),
        occupiedUnits: properties.reduce((s: number, p: any) =>
          s + (p.units?.filter((u: any) => u.status === 'occupied').length ?? 0), 0),
        totalTransactions: totalPayments,
        allTimeCommission: allTimeCommission ?? 0,
      },
    }
  }

  /**
   * Search users across all roles — agents, owners, tenants.
   */
  async searchUsers(query: string, role?: string): Promise<object[]> {
    const { Op } = require('sequelize')

    const where: Record<string, unknown> = {
      [Op.or]: [
        { full_name: { [Op.iLike]: `%${query}%` } },
        { email: { [Op.iLike]: `%${query}%` } },
        { phone: { [Op.iLike]: `%${query}%` } },
      ],
    }

    if (role) where['role'] = role

    const users = await User.findAll({
      where,
      attributes: ['id', 'full_name', 'email', 'phone', 'role', 'is_active', 'created_at', 'last_login_at'],
      limit: 50,
      order: [['created_at', 'DESC']],
    })

    return users.map(u => u.toJSON())
  }

  /**
   * Platform-wide stats for dashboard — agents, landlords, tenants, properties.
   */
  async dashboardStats(): Promise<object> {
    const { Owner, Tenant } = require('@models/index')
    const { UserRole } = require('@shared-types/auth.types')

    const [
      totalAgents, activeAgents, deactivatedAgents,
      totalOwners, totalTenants, totalProperties,
      totalTransactions,
    ] = await Promise.all([
      User.count({ where: { role: UserRole.AGENT } }),
      User.count({ where: { role: UserRole.AGENT, is_active: true } }),
      User.count({ where: { role: UserRole.AGENT, is_active: false } }),
      Owner.count(), // owners live in their own table, not as users
      Tenant.count({ where: { is_active: true } }),
      Property.count({ where: { is_active: true } }),
      Payment.count({ where: { is_voided: false } }),
    ])

    return {
      agents: { total: totalAgents, active: activeAgents, deactivated: deactivatedAgents },
      owners: { total: totalOwners },
      tenants: { total: totalTenants },
      properties: { total: totalProperties },
      transactions: { total: totalTransactions },
    }
  }

  /**
   * Recent activity feed — cross-platform events.
   */
  async recentActivity(limit = 30): Promise<object[]> {
    // Pull recent payments as activity events
    const payments = await Payment.findAll({
      where: { is_voided: false },
      include: [
        { model: Agent, as: 'agent', attributes: ['id', 'business_name'] },
        { model: Tenant, as: 'tenant', attributes: ['id', 'full_name'] },
        { model: Property, as: 'property', attributes: ['id', 'name'] },
      ],
      order: [['created_at', 'DESC']],
      limit,
    })

    // Pull recent registrations
    const recentUsers = await User.findAll({
      attributes: ['id', 'full_name', 'email', 'role', 'is_active', 'created_at'],
      order: [['created_at', 'DESC']],
      limit: 10,
    })

    const paymentEvents = payments.map((p: any) => ({
      type: 'payment',
      id: p.id,
      title: `Payment received — KES ${p.gross_amount.toLocaleString()}`,
      subtitle: `${(p.tenant as any)?.full_name ?? 'Unknown'} → ${(p.property as any)?.name}`,
      meta: `Agent: ${(p.agent as any)?.business_name ?? '—'}`,
      timestamp: p.created_at,
      amount: p.gross_amount,
      fee: p.platform_fee,
    }))

    const registrationEvents = recentUsers.map((u: any) => ({
      type: 'registration',
      id: u.id,
      title: `New ${u.role} registered`,
      subtitle: u.full_name,
      meta: u.email,
      timestamp: u.created_at,
    }))

    return [...paymentEvents, ...registrationEvents]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, limit)
  }
  /**
   * List all owners across the platform with their property count.
   */
  async listOwners(): Promise<object[]> {
    const { Owner, Property, User } = require('@models/index')
    const owners = await Owner.findAll({
      include: [{ model: Property, as: 'properties', attributes: ['id', 'name'] }],
      order: [['created_at', 'DESC']],
    })
    return owners.map((o: any) => ({
      id: o.id,
      fullName: o.full_name,
      phone: o.phone,
      email: o.email,
      agentId: o.agent_id,
      propertyCount: o.properties?.length ?? 0,
      properties: o.properties?.map((p: any) => ({ id: p.id, name: p.name })) ?? [],
      joinedAt: o.created_at,
      hasPortalAccess: !!o.password_hash && !o.must_change_password,
    }))
  }

  async deleteOwner(ownerId: string): Promise<void> {
    const { Owner, Property } = require('@models/index')
    const owner = await Owner.findByPk(ownerId)
    if (!owner) throw new AppError('Owner not found', 404)
    // properties.owner_id is required, so an owner with properties can't be removed
    const count = await Property.count({ where: { owner_id: ownerId } })
    if (count > 0) {
      throw new AppError(
        `This owner still has ${count} propert${count === 1 ? 'y' : 'ies'}. Delete or move them first.`,
        409,
      )
    }
    await owner.destroy()
    logger.info('Owner deleted by admin — ownerId: ' + ownerId)
  }

  /**
   * Permanently delete an agent and ALL their data, in one transaction so it
   * either all goes or nothing does. Order follows the foreign keys:
   * maintenance, reminders, STK requests, payments, reports → tenants → units →
   * rent groups → properties → owners → agent → user.
   */
  async deleteAgent(agentId: string): Promise<void> {
    const {
      Agent, User, Property, Unit, UnitTypeGroup, Tenant, Maintenance,
      Payment, Owner, StkRequest, OwnerReport, ReminderLog, Charge, MeterReading, SuspensePayment, LeaseAgreement, LeaseTemplate, TenantDocument,
    } = require('@models/index')
    const { sequelize } = require('@config/db')

    const agent = await Agent.findByPk(agentId, {
      include: [{ model: User, as: 'user' }],
    })
    if (!agent) throw new AppError('Agent not found', 404)
    const user = agent.user as any

    await sequelize.transaction(async (transaction: unknown) => {
      const t = { transaction }
      const properties = await Property.findAll({ where: { agent_id: agentId }, attributes: ['id'], ...t })
      const propertyIds = properties.map((p: any) => p.id)
      const units = propertyIds.length
        ? await Unit.findAll({ where: { property_id: propertyIds }, attributes: ['id'], ...t })
        : []
      const unitIds = units.map((u: any) => u.id)

      if (propertyIds.length) {
        await Maintenance.destroy({ where: { property_id: propertyIds }, ...t })
        await ReminderLog.destroy({ where: { property_id: propertyIds }, ...t })
        await OwnerReport.destroy({ where: { property_id: propertyIds }, ...t })
      }
      if (user) await Maintenance.destroy({ where: { created_by: user.id }, ...t })
      await StkRequest.destroy({ where: { agent_id: agentId }, ...t })
      if (propertyIds.length) await MeterReading.destroy({ where: { property_id: propertyIds }, ...t })
      await Charge.destroy({ where: { agent_id: agentId }, ...t })
      await LeaseAgreement.destroy({ where: { agent_id: agentId }, ...t })
      await LeaseTemplate.destroy({ where: { agent_id: agentId }, ...t })
      await TenantDocument.destroy({ where: { agent_id: agentId }, ...t })
      // Unmatched-payment records are kept for the paybill's books, detached from the agent
      await SuspensePayment.update({ agent_id: null, payment_id: null }, { where: { agent_id: agentId }, ...t })
      await Payment.destroy({ where: { agent_id: agentId }, ...t })
      if (unitIds.length) await Tenant.destroy({ where: { unit_id: unitIds }, ...t })
      if (propertyIds.length) {
        await Unit.destroy({ where: { property_id: propertyIds }, ...t })
        await UnitTypeGroup.destroy({ where: { property_id: propertyIds }, ...t })
        await Property.destroy({ where: { agent_id: agentId }, ...t })
      }
      await Owner.destroy({ where: { agent_id: agentId }, ...t })
      await agent.destroy(t)
      if (user) await user.destroy(t)
    })

    logger.info('Agent permanently deleted — agentId: ' + agentId)
  }

}