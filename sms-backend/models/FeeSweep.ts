import {
  Table, Column, Model, DataType, PrimaryKey, Default, AllowNull, CreatedAt, UpdatedAt,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'

/**
 * One transfer of the platform's 0.5% fees from the paybill to the platform
 * owner's bank account. Each payment's fee is swept once (payments.fee_sweep_id).
 */
@Table({ tableName: 'fee_sweeps', timestamps: true, underscored: true })
export class FeeSweep extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare amount: number

  @Default(0)
  @Column(DataType.INTEGER)
  declare payments_count: number

  @Column(DataType.STRING(10))
  declare paybill: string

  @Column(DataType.STRING(30))
  declare account: string

  /** processing | sent | failed | unconfirmed */
  @Default('processing')
  @Column(DataType.STRING(20))
  declare status: string

  /** Safaricom ConversationID */
  @Column(DataType.STRING(80))
  declare ref: string | null

  @Column(DataType.STRING(40))
  declare receipt: string | null

  @Column(DataType.STRING(255))
  declare error: string | null

  /** 'auto' or the admin's user id */
  @Column(DataType.STRING(60))
  declare started_by: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
