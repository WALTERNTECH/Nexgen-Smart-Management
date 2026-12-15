import { Table, Column, Model, DataType, PrimaryKey, Default, AllowNull, CreatedAt, UpdatedAt } from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'

export type LeaseStatus = 'sent' | 'viewed' | 'signed' | 'cancelled'

/**
 * One lease sent to one tenant. The wording (or the PDF's fingerprint) and
 * the terms are copied in when it is sent, so later edits to the template
 * never change what the tenant saw and signed.
 */
@Table({
  tableName: 'lease_agreements', timestamps: true, underscored: true,
  indexes: [
    { fields: ['agent_id', 'created_at'], name: 'lease_agreements_agent' },
    { fields: ['tenant_id'], name: 'lease_agreements_tenant' },
    { fields: ['token_hash'], name: 'lease_agreements_token', unique: true },
  ],
})
export class LeaseAgreement extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false) @Column(DataType.UUID) declare agent_id: string
  @AllowNull(false) @Column(DataType.UUID) declare tenant_id: string
  @AllowNull(false) @Column(DataType.UUID) declare unit_id: string
  @AllowNull(false) @Column(DataType.UUID) declare property_id: string
  @Column(DataType.UUID) declare template_id: string | null

  @AllowNull(false) @Column(DataType.STRING(160)) declare title: string
  @AllowNull(false) @Default('text') @Column(DataType.STRING(10)) declare kind: 'text' | 'pdf'

  /** The filled-in wording the tenant reads (text leases) */
  @Column(DataType.TEXT) declare body: string | null

  /** Rent, deposit, dates and the other figures, as agreed when sent */
  @AllowNull(false) @Default({}) @Column(DataType.JSONB) declare terms: Record<string, unknown>

  @AllowNull(false) @Column(DataType.DATEONLY) declare start_date: string
  @Column(DataType.DATEONLY) declare end_date: string | null

  @AllowNull(false) @Default('sent') @Column(DataType.STRING(12)) declare status: LeaseStatus

  /** SHA-256 of the signing link's secret (the secret itself is only in the SMS) */
  @Column(DataType.STRING(64)) declare token_hash: string | null
  @Column(DataType.DATE) declare token_expires_at: Date | null

  /** SHA-256 of exactly what was sent: the wording or PDF plus the terms */
  @AllowNull(false) @Column(DataType.STRING(64)) declare document_hash: string

  @Column(DataType.DATE) declare sent_at: Date | null
  @Column(DataType.DATE) declare viewed_at: Date | null
  @Column(DataType.DATE) declare signed_at: Date | null
  @Column(DataType.STRING(120)) declare signer_name: string | null
  /** The drawn signature, a small PNG as a data URL */
  @Column(DataType.TEXT) declare signature: string | null
  @Column(DataType.STRING(64)) declare signer_ip: string | null
  @Column(DataType.STRING(255)) declare signer_device: string | null
  @Column(DataType.UUID) declare created_by: string | null

  @CreatedAt declare created_at: Date
  @UpdatedAt declare updated_at: Date
}
