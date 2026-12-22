import {
  Table, Column, Model, DataType, PrimaryKey, Default, AllowNull, CreatedAt, UpdatedAt, Index,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'

/**
 * One settlement: all of an agent's rent shares waiting at the settlement
 * time, sent in one transfer (parts of at most 250,000), so Safaricom's
 * charge is paid once instead of on every payment. The charge comes out of
 * the agent's total. Payments in it carry payout_batch_id.
 */
@Table({ tableName: 'payout_batches', timestamps: true, underscored: true })
export class PayoutBatch extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @Index('payout_batches_agent')
  @AllowNull(false)
  @Column(DataType.UUID)
  declare agent_id: string

  /** Sum of the agents' shares in it */
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare amount: number

  @Default(0)
  @Column(DataType.INTEGER)
  declare payments_count: number

  /** processing | sent | failed | unconfirmed | held */
  @Index('payout_batches_status')
  @Default('processing')
  @Column(DataType.STRING(20))
  declare status: string

  /** Where the last request went (the agent's account at the time) */
  @Column(DataType.STRING(10))
  declare paybill: string | null

  @Column(DataType.STRING(30))
  declare account: string | null

  /** Of amount, paid so far (parts plus their charges); the part in flight and its charge */
  @Default(0)
  @Column(DataType.INTEGER)
  declare done: number

  @Default(0)
  @Column(DataType.INTEGER)
  declare charge: number

  @Column(DataType.INTEGER)
  declare part: number | null

  @Column(DataType.INTEGER)
  declare part_charge: number | null

  /** Safaricom ConversationID of the request in flight */
  @Column(DataType.STRING(100))
  declare ref: string | null

  @Column(DataType.STRING(120))
  declare receipt: string | null

  @Column(DataType.STRING(255))
  declare error: string | null

  @Default(0)
  @Column(DataType.INTEGER)
  declare attempts: number

  @Column(DataType.DATE)
  declare last_attempt_at: Date | null

  /** 'gateway' (FPESA Markets) or 'daraja' (direct) */
  @Column(DataType.STRING(10))
  declare via: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
