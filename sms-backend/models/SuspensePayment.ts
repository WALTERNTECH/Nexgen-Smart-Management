import {
  Table, Column, Model, DataType, PrimaryKey, Default,
  AllowNull, CreatedAt, UpdatedAt, Unique,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'

/**
 * An M-Pesa payment whose account reference matched no unit. It waits here
 * until the agent (or an admin, if no agent could be identified) assigns it
 * to a unit, which records it as a normal payment and pays the agent out.
 */
@Table({
  tableName: 'suspense_payments',
  timestamps: true,
  underscored: true,
  indexes: [{ fields: ['agent_id', 'status'], name: 'suspense_agent_status' }],
})
export class SuspensePayment extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @Unique
  @AllowNull(false)
  @Column(DataType.STRING(30))
  declare trans_id: string

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare amount: number

  @Column(DataType.STRING(60))
  declare bill_ref: string | null

  @Column(DataType.STRING(80))
  declare msisdn: string | null

  @Column(DataType.STRING(120))
  declare payer_name: string | null

  @Column(DataType.STRING(20))
  declare trans_time: string | null

  /** Agent the reference points to (property code matched, unit did not) */
  @Column(DataType.UUID)
  declare agent_id: string | null

  /** open | assigned */
  // open: ours, not matched to a unit yet · assigned · foreign: another business's payment on a shared paybill
  @Default('open')
  @Column(DataType.STRING(12))
  declare status: string

  @Column(DataType.UUID)
  declare payment_id: string | null

  /** The callback exactly as Safaricom sent it (kept for payments that are not ours, to pass on) */
  @Column(DataType.JSONB)
  declare raw: Record<string, unknown> | null

  /** For payments that belong to another business on a shared paybill: passed on to its system? */
  @Column(DataType.STRING(12))
  declare forward_status: string | null

  @Default(0)
  @Column(DataType.INTEGER)
  declare forward_attempts: number

  @Column(DataType.DATE)
  declare forwarded_at: Date | null

  @Column(DataType.STRING(255))
  declare forward_error: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
