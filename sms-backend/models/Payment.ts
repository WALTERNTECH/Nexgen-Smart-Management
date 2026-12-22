import {
  Table, Column, Model, DataType, PrimaryKey, Default,
  AllowNull, ForeignKey, CreatedAt, UpdatedAt, Unique,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'
import { Unit } from './Unit'
import { Tenant } from './Tenant'
import { Property } from './Property'
import { Agent } from './Agent'
import { User } from './User'

export enum PaymentMethod {
  KOPOKOPO = 'kopokopo',
  MPESA_STK = 'mpesa_stk',
  CASH = 'cash',
  BANK = 'bank',
  PAYBILL = 'paybill',
}

@Table({
  tableName: 'payments',
  timestamps: true,
  underscored: true,
  indexes: [
    { fields: ['agent_id', 'month', 'year'], name: 'payments_agent_month_year' },
    { fields: ['property_id', 'month', 'year'], name: 'payments_property_month_year' },
    { fields: ['unit_id', 'month', 'year'], name: 'payments_unit_month_year' },
    { fields: ['tenant_id'], name: 'payments_tenant' },
    { fields: ['agent_id', 'created_at'], name: 'payments_agent_created' },
    { fields: ['payout_status'], name: 'payments_payout_status' },
  ],
})
export class Payment extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false)
  @ForeignKey(() => Unit)
  @Column(DataType.UUID)
  declare unit_id: string

  @ForeignKey(() => Tenant)
  @Column(DataType.UUID)
  declare tenant_id: string | null

  @AllowNull(false)
  @ForeignKey(() => Property)
  @Column(DataType.UUID)
  declare property_id: string

  @AllowNull(false)
  @ForeignKey(() => Agent)
  @Column(DataType.UUID)
  declare agent_id: string

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare gross_amount: number

  @Default(0)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare platform_fee: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare agent_amount: number

  @AllowNull(false)
  @Column({ type: DataType.INTEGER, validate: { min: 1, max: 12 } })
  declare month: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare year: number

  @AllowNull(false)
  @Column(DataType.ENUM(...Object.values(PaymentMethod)))
  declare payment_method: PaymentMethod

  @Unique
  @Column(DataType.STRING(20))
  declare mpesa_receipt: string | null

  @Column(DataType.STRING(100))
  declare kopokopo_payment_ref: string | null

  /** As Safaricom sent it: a number, a masked number or a 64-character hash */
  @Column(DataType.STRING(80))
  declare payer_phone: string | null

  @Default(false)
  @Column(DataType.BOOLEAN)
  declare split_confirmed: boolean

  @ForeignKey(() => User)
  @Column(DataType.UUID)
  declare recorded_by: string | null

  @Column(DataType.DATE)
  declare confirmed_at: Date | null

  @Default(false)
  @Column(DataType.BOOLEAN)
  declare is_voided: boolean

  @Column(DataType.STRING(255))
  declare voided_reason: string | null

  @Column(DataType.DATE)
  declare voided_at: Date | null

  @Column(DataType.STRING(120))
  declare payer_name: string | null

  @Column(DataType.STRING(500))
  declare notes: string | null

  /** Set by the app for payments recorded offline: syncing twice saves once. */
  @Column(DataType.STRING(64))
  declare client_ref: string | null

  /**
   * Payout of agent_amount to the agent's bank:
   *  none        — money never passed through the platform (cash/bank entry)
   *  pending     — waiting to be sent
   *  processing  — sent to Safaricom, waiting for the result
   *  sent        — confirmed by Safaricom
   *  failed      — Safaricom rejected it (retried automatically)
   *  held        — cannot be sent yet (no payout account / payouts not set up)
   */
  @Default('none')
  @Column(DataType.STRING(20))
  declare payout_status: string

  /** Safaricom ConversationID of the payout request */
  @Column(DataType.STRING(100))
  declare payout_ref: string | null

  /** Safaricom receipt of the completed payout */
  @Column(DataType.STRING(40))
  declare payout_receipt: string | null

  @Column(DataType.STRING(255))
  declare payout_error: string | null

  @Default(0)
  @Column(DataType.INTEGER)
  declare payout_attempts: number

  @Column(DataType.DATE)
  declare payout_last_attempt_at: Date | null

  /** Of agent_amount, how much is paid out so far (parts sent plus their charges) */
  @Default(0)
  @Column(DataType.INTEGER)
  declare payout_done: number

  /** Safaricom's charges deducted from the payout so far */
  @Default(0)
  @Column(DataType.INTEGER)
  declare payout_charge: number

  /** The part of agent_amount the request in flight covers (at most 250,000), and its charge */
  @Column(DataType.INTEGER)
  declare payout_part: number | null

  @Column(DataType.INTEGER)
  declare payout_part_charge: number | null

  /** The daily settlement this share was paid in (none when paid on its own) */
  @Column(DataType.UUID)
  declare payout_batch_id: string | null

  /** How the last request went out: 'gateway' (FPESA Markets) or 'daraja' (direct) */
  @Column(DataType.STRING(10))
  declare payout_via: string | null

  /** The transfer that sent this payment's platform fee to the owner's bank */
  @Column(DataType.UUID)
  declare fee_sweep_id: string | null


  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date

  // Association fields — populated via Sequelize includes
  declare unit?: Unit
  declare tenant?: Tenant
  declare property?: Property
  declare agent?: Agent
  declare recorder?: User
}
