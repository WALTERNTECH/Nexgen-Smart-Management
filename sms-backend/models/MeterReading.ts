import {
  Table, Column, Model, DataType, PrimaryKey, Default,
  AllowNull, ForeignKey, CreatedAt, UpdatedAt,
} from 'sequelize-typescript'
import { v4 as uuidv4 } from 'uuid'
import { Unit } from './Unit'
import { Property } from './Property'

/** A monthly meter reading for one unit; the bill is (current − previous) × rate. */
@Table({
  tableName: 'meter_readings',
  timestamps: true,
  underscored: true,
  indexes: [
    { unique: true, fields: ['unit_id', 'utility', 'year', 'month'], name: 'meter_readings_unit_period' },
    { fields: ['property_id', 'utility', 'year', 'month'], name: 'meter_readings_property_period' },
  ],
})
export class MeterReading extends Model {
  @PrimaryKey
  @Default(() => uuidv4())
  @Column(DataType.UUID)
  declare id: string

  @AllowNull(false)
  @ForeignKey(() => Property)
  @Column(DataType.UUID)
  declare property_id: string

  @AllowNull(false)
  @ForeignKey(() => Unit)
  @Column(DataType.UUID)
  declare unit_id: string

  @Column(DataType.UUID)
  declare tenant_id: string | null

  /** water | electricity */
  @AllowNull(false)
  @Column(DataType.STRING(12))
  declare utility: string

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare year: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare month: number

  @AllowNull(false)
  @Column(DataType.DECIMAL(12, 2))
  declare previous_reading: number

  @AllowNull(false)
  @Column(DataType.DECIMAL(12, 2))
  declare current_reading: number

  @AllowNull(false)
  @Column(DataType.DECIMAL(12, 2))
  declare consumption: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare rate: number

  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare amount: number

  @Column(DataType.UUID)
  declare charge_id: string | null

  @CreatedAt
  declare created_at: Date

  @UpdatedAt
  declare updated_at: Date
}
