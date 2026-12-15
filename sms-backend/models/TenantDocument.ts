import { Table, Column, Model, DataType, PrimaryKey, Default, AllowNull, CreatedAt, UpdatedAt } from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'

/** A file kept on a tenant's record: a lease signed on paper, an ID copy, a letter. */
@Table({ tableName: 'tenant_documents', timestamps: true, underscored: true, indexes: [{ fields: ['tenant_id'], name: 'tenant_documents_tenant' }] })
export class TenantDocument extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false) @Column(DataType.UUID) declare agent_id: string
  @AllowNull(false) @Column(DataType.UUID) declare tenant_id: string
  @AllowNull(false) @Column(DataType.STRING(160)) declare title: string
  /** lease | id | other */
  @AllowNull(false) @Default('other') @Column(DataType.STRING(12)) declare kind: string
  @AllowNull(false) @Column(DataType.STRING(80)) declare mime: string
  @AllowNull(false) @Column(DataType.STRING(160)) declare file_name: string
  @AllowNull(false) @Column(DataType.INTEGER) declare size: number
  @AllowNull(false) @Column(DataType.BLOB) declare data: Buffer
  @Column(DataType.UUID) declare created_by: string | null

  @CreatedAt declare created_at: Date
  @UpdatedAt declare updated_at: Date
}
