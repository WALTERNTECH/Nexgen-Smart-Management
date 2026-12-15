import {
  Table, Column, Model, DataType, PrimaryKey, Default,
  AllowNull, ForeignKey, CreatedAt, UpdatedAt,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'
import { Tenant } from './Tenant'
import { Unit } from './Unit'
import { Property } from './Property'
import { Agent } from './Agent'

/**
 * One line on a tenant's account: what they owe for a month.
 * Balance = sum(charges) − sum(payments). Rent, flat utilities and the
 * service charge are created automatically each month; metered water and
 * electricity come from meter readings; penalties after the due day.
 */
export enum ChargeType {
  RENT = 'rent',
  WATER = 'water',
  ELECTRICITY = 'electricity',
  SERVICE = 'service',
  PENALTY = 'penalty',
  OPENING = 'opening',
  /** Security deposit not yet paid at move-in, so the tenant can pay it by M-Pesa */
  DEPOSIT = 'deposit',
  OTHER = 'other',
}

@Table({
  tableName: 'charges',
  timestamps: true,
  underscored: true,
  indexes: [
    { fields: ['tenant_id', 'year', 'month'], name: 'charges_tenant_period' },
    { fields: ['property_id', 'year', 'month'], name: 'charges_property_period' },
    { fields: ['agent_id', 'year', 'month'], name: 'charges_agent_period' },
  ],
})
export class Charge extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false)
  @ForeignKey(() => Agent)
  @Column(DataType.UUID)
  declare agent_id: string

  @AllowNull(false)
  @ForeignKey(() => Property)
  @Column(DataType.UUID)
  declare property_id: string

  @AllowNull(false)
  @ForeignKey(() => Unit)
  @Column(DataType.UUID)
  declare unit_id: string

  @AllowNull(false)
  @ForeignKey(() => Tenant)
  @Column(DataType.UUID)
  declare tenant_id: string

  @AllowNull(false)
  @Column(DataType.STRING(20))
  declare type: ChargeType

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare year: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare month: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare amount: number

  @Column(DataType.STRING(255))
  declare description: string | null

  @Column(DataType.UUID)
  declare created_by: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date

  declare tenant?: Tenant
  declare unit?: Unit
  declare property?: Property
}
