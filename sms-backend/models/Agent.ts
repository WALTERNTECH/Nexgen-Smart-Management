import {
  Table, Column, Model, DataType, PrimaryKey, Default,
  AllowNull, ForeignKey, CreatedAt, UpdatedAt, Unique,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'
import { User } from './User'

export interface ReminderSchedule {
  day1: number
  day2: number
  day3: number
  /** Days before rent is due to send a first, friendly nudge; 0 is off */
  before?: number
  channels: Array<'whatsapp' | 'sms'>
}

const DEFAULT_SCHEDULE: ReminderSchedule = {
  day1: 1,
  day2: 7,
  day3: 15,
  channels: ['sms'],
}

@Table({ tableName: 'agents', timestamps: true, underscored: true })
export class Agent extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @Unique
  @AllowNull(false)
  @ForeignKey(() => User)
  @Column(DataType.UUID)
  declare user_id: string

  @Column(DataType.STRING(255))
  declare business_name: string

  /** Town or estate the agency operates from */
  @Column(DataType.STRING(120))
  declare office_location: string | null

  @Column(DataType.STRING(20))
  declare id_number: string | null

  @Column(DataType.STRING(20))
  declare kra_pin: string | null

  // ── Where the agent's share of each M-Pesa payment is sent ──────────────
  /** Bank code from the bank list (e.g. "equity"), or "other" for any other paybill */
  @Column(DataType.STRING(40))
  declare payout_bank: string | null

  /** Safaricom paybill that receives the payout (the bank's paybill) */
  @Column(DataType.STRING(10))
  declare payout_paybill: string | null

  /** Account number at the bank (the paybill's account reference) */
  @Column(DataType.STRING(40))
  declare payout_account: string | null

  @Column(DataType.STRING(120))
  declare payout_account_name: string | null

  // Legacy fields kept for older rows
  @Column(DataType.STRING(20))
  declare mpesa_number: string

  @Column(DataType.STRING(20))
  declare paybill_number: string

  @Default(DEFAULT_SCHEDULE)
  @AllowNull(false)
  @Column(DataType.JSONB)
  declare reminder_schedule: ReminderSchedule

  @Column(DataType.TEXT)
  declare reminder_template_wa: string

  /** The name tenants see at the start of their texts; empty uses the business name */
  @Column(DataType.STRING(25))
  declare reminder_name: string | null

  /** Reminder to tenants who have paid nothing towards what they owe */
  @Column(DataType.TEXT)
  declare reminder_template_sms: string

  /** Reminder to tenants who have paid part of what they owe */
  @Column(DataType.TEXT)
  declare reminder_template_partial: string | null

  /** Management fee the agent charges the owner (deducted on owner statements) */
  @Default(10.00)
  @Column(DataType.DECIMAL(5, 2))
  declare agent_fee_percent: number

  /** Platform fee taken from each M-Pesa payment before the payout */
  @Default(0.50)
  @Column(DataType.DECIMAL(5, 2))
  declare platform_fee_percent: number

  @Default(5)
  @Column(DataType.INTEGER)
  declare report_auto_send_day: number

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date

  // Association fields
  declare user?: import('./User').User
}
