import {
  Table, Column, Model, DataType, PrimaryKey, Default,
  AllowNull, ForeignKey, CreatedAt, UpdatedAt, Unique,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'
import { Agent } from './Agent'
import { Owner } from './Owner'
import { UnitTypeGroup } from './UnitTypeGroup'

export enum PaymentMethod {
  KOPOKOPO = 'kopokopo',
  DARAJA_MANUAL = 'daraja_manual',
}

@Table({ tableName: 'properties', timestamps: true, underscored: true, indexes: [{ fields: ['agent_id'], name: 'properties_agent' }, { fields: ['owner_id'], name: 'properties_owner' }] })
export class Property extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false)
  @ForeignKey(() => Agent)
  @Column(DataType.UUID)
  declare agent_id: string

  @AllowNull(false)
  @ForeignKey(() => Owner)
  @Column(DataType.UUID)
  declare owner_id: string

  @AllowNull(false)
  @Column(DataType.STRING(255))
  declare name: string

  @AllowNull(false)
  @Column(DataType.STRING(500))
  declare location: string

  /**
   * Fallback rent for units with no unit_type_group assigned.
   * Most properties define rent via UnitTypeGroup instead — this
   * exists for simple single-tier properties or legacy data.
   */
  @Default(0)
  @Column(DataType.INTEGER)
  declare default_rent: number

  @Default('2563EB')
  @Column(DataType.CHAR(6))
  declare color_hex: string

  @Default(PaymentMethod.KOPOKOPO)
  @Column(DataType.ENUM(...Object.values(PaymentMethod)))
  declare payment_method: PaymentMethod

  /**
   * Short code tenants type before the unit number as the M-Pesa account,
   * e.g. code "SU42" + unit "A1" → account "SU42A1". Unique platform-wide.
   */
  @Unique
  @Column(DataType.STRING(8))
  declare pay_code: string | null

  /** Day of the month rent is due; a late fee applies after it */
  @Default(5)
  @Column(DataType.INTEGER)
  declare rent_due_day: number

  /** Flat late fee added once a month when rent is unpaid after the due day (0 = off) */
  @Default(0)
  @Column(DataType.INTEGER)
  declare late_fee: number

  /** Water billing: none | metered (KES per unit used) | flat (KES per month) */
  @Default('none')
  @Column(DataType.STRING(10))
  declare water_billing: string

  @Default(0)
  @Column(DataType.INTEGER)
  declare water_rate: number

  @Default('none')
  @Column(DataType.STRING(10))
  declare electricity_billing: string

  @Default(0)
  @Column(DataType.INTEGER)
  declare electricity_rate: number

  /** Monthly service charge per occupied unit (garbage, security...) */
  @Default(0)
  @Column(DataType.INTEGER)
  declare service_charge: number

  @Default(true)
  @Column(DataType.BOOLEAN)
  declare is_active: boolean

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date

  // Association fields — populated via Sequelize includes
  declare agent?: Agent
  declare owner?: Owner
  declare units?: import('./Unit').Unit[]
  declare unit_type_groups?: UnitTypeGroup[]
  declare payments?: import('./Payment').Payment[]
  declare maintenance_items?: import('./Maintenance').Maintenance[]
  declare owner_reports?: import('./OwnerReport').OwnerReport[]
}
