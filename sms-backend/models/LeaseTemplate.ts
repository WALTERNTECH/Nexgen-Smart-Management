import { Table, Column, Model, DataType, PrimaryKey, Default, AllowNull, CreatedAt, UpdatedAt } from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'

/**
 * A lease agreement an agency keeps for sending to tenants: either text
 * written in the app (with fields such as [Tenant Name] filled per tenant)
 * or the agency's own PDF. A PDF template is never changed once saved, so
 * leases sent from it always point at the exact document the tenant signed.
 */
@Table({ tableName: 'lease_templates', timestamps: true, underscored: true, indexes: [{ fields: ['agent_id'], name: 'lease_templates_agent' }] })
export class LeaseTemplate extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false)
  @Column(DataType.UUID)
  declare agent_id: string

  @AllowNull(false)
  @Column(DataType.STRING(120))
  declare name: string

  /** 'text' (written in the app) or 'pdf' (uploaded) */
  @AllowNull(false)
  @Default('text')
  @Column(DataType.STRING(10))
  declare kind: 'text' | 'pdf'

  @Column(DataType.TEXT)
  declare body: string | null

  @Column(DataType.BLOB)
  declare file: Buffer | null

  @Column(DataType.STRING(160))
  declare file_name: string | null

  @Column(DataType.INTEGER)
  declare file_size: number | null

  @Column(DataType.STRING(64))
  declare file_sha256: string | null

  /** Hidden from the list (kept because leases were sent from it) */
  @Default(false)
  @Column(DataType.BOOLEAN)
  declare is_archived: boolean

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
