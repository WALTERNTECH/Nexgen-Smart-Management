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
  @Default('open')
  @Column(DataType.STRING(12))
  declare status: string

  @Column(DataType.UUID)
  declare payment_id: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
