import { Table, Column, Model, DataType, PrimaryKey, UpdatedAt, CreatedAt } from 'sequelize-typescript'

/** Platform-wide settings set from the admin console (e.g. the M-Pesa paybill). */
@Table({ tableName: 'platform_settings', timestamps: true, underscored: true })
export class PlatformSetting extends Model {
  @PrimaryKey
  @Column(DataType.STRING(60))
  declare key: string

  @Column(DataType.JSONB)
  declare value: Record<string, unknown>

  @Column(DataType.UUID)
  declare updated_by: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
