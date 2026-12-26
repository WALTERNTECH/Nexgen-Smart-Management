import dotenv from 'dotenv'
dotenv.config()

import 'reflect-metadata'
import crypto from 'crypto'
import pg from 'pg'
import { Sequelize } from 'sequelize-typescript'
import { logger } from './logger'

// Postgres schema that holds every table. The login role's search_path points
// here too, so raw SQL without a schema prefix lands in the same place.
export const DB_SCHEMA = process.env.DB_SCHEMA || 'public'

const isServerless = !!process.env.VERCEL

function createSequelize(): Sequelize {
  const databaseUrl = process.env.DATABASE_URL

  if (databaseUrl) {
    logger.info(`DB: connecting via DATABASE_URL (schema ${DB_SCHEMA})`)
    return new Sequelize(databaseUrl, {
      dialect: 'postgres',
      // Passing the driver explicitly lets bundlers (Vercel) include it.
      dialectModule: pg,
      models: [],
      logging: false,
      define: { schema: DB_SCHEMA },
      dialectOptions: {
        ssl: { require: true, rejectUnauthorized: false },
      },
      // Serverless functions are many small processes: keep each pool tiny.
      pool: isServerless
        ? { max: 3, min: 0, acquire: 20000, idle: 5000, evict: 5000 }
        : { max: 5, min: 1, acquire: 30000, idle: 10000 },
    })
  }

  logger.info('DB: connecting via DB_HOST (local dev)')
  return new Sequelize({
    dialect: 'postgres',
    dialectModule: pg,
    host:     process.env.DB_HOST     ?? 'localhost',
    port:     Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME     ?? 'sms_agent_db',
    username: process.env.DB_USER     ?? 'postgres',
    password: process.env.DB_PASSWORD ?? '',
    models: [],
    define: { schema: DB_SCHEMA },
    logging: (sql) => logger.debug(sql),
    pool: { max: 10, min: 2, acquire: 30000, idle: 10000 },
  })
}

export const sequelize = createSequelize()

export async function connectDatabase(): Promise<void> {
  try {
    await sequelize.authenticate()
    logger.info('Database connected successfully')
  } catch (error) {
    logger.error('Database connection failed:', error)
    throw error
  }
}

/**
 * Brings the schema up to date without losing data:
 *  1. creates missing tables (sync without force/alter),
 *  2. adds enum values that were added to the models later,
 *  3. adds columns that were added to the models after the tables existed.
 *
 * Earlier versions dropped the enum types with CASCADE before syncing, which
 * silently dropped users.role and properties.payment_method on every boot.
 */
export async function syncDatabase(): Promise<void> {
  try {
    if (DB_SCHEMA !== 'public') {
      // CREATE SCHEMA needs database-level rights even with IF NOT EXISTS,
      // so only try when the schema is actually missing.
      const [rows] = await sequelize.query(
        `SELECT 1 FROM pg_namespace WHERE nspname = :schema`,
        { replacements: { schema: DB_SCHEMA } },
      )
      if (rows.length === 0) await sequelize.query(`CREATE SCHEMA "${DB_SCHEMA}"`)
    }

    const S = DB_SCHEMA
    const q = (sql: string) => sequelize.query(sql).catch((e: Error) => logger.warn('Patch skipped: ' + e.message))
    const renameColumn = (table: string, from: string, to: string) => q(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = '${S}' AND table_name = '${table}' AND column_name = '${from}')
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = '${S}' AND table_name = '${table}' AND column_name = '${to}')
        THEN ALTER TABLE "${S}"."${table}" RENAME COLUMN "${from}" TO "${to}"; END IF;
      END $$`)

    // ── Before sync: bring existing tables to the model shape, so that sync
    //    can create indexes on the new columns.
    await renameColumn('payments', 'waltern_fee', 'platform_fee')
    await renameColumn('payments', 'b2c_status', 'payout_status')
    await renameColumn('payments', 'intasend_ref', 'payout_ref')
    await renameColumn('payments', 'b2c_attempts', 'payout_attempts')
    await renameColumn('payments', 'b2c_last_attempt_at', 'payout_last_attempt_at')
    await renameColumn('agents', 'waltern_fee_percent', 'platform_fee_percent')
    await renameColumn('owner_reports', 'waltern_fee_total', 'platform_fee_total')

    const columns: Array<[string, string, string]> = [
      ['tenants', 'password_hash', 'VARCHAR(255)'],
      ['tenants', 'must_change_password', 'BOOLEAN DEFAULT true'],
      ['tenants', 'last_login_at', 'TIMESTAMPTZ'],
      ['tenants', 'email', 'VARCHAR(255)'],
      ['tenants', 'emergency_contact', 'VARCHAR(120)'],
      ['tenants', 'opening_balance', 'INTEGER DEFAULT 0'],
      ['tenants', 'move_out_date', 'DATE'],
      ['tenants', 'deposit_refunded', 'INTEGER DEFAULT 0'],
      ['tenants', 'move_out_note', 'VARCHAR(500)'],
      ['tenants', 'notice_date', 'DATE'],
      ['tenants', 'planned_move_out', 'DATE'],
      ['owners', 'password_hash', 'VARCHAR(255)'],
      ['owners', 'must_change_password', 'BOOLEAN DEFAULT true'],
      ['owners', 'last_login_at', 'TIMESTAMPTZ'],
      ['users', 'deactivation_reason', 'TEXT'],
      ['users', 'deactivated_by', 'UUID'],
      ['users', 'deactivated_at', 'TIMESTAMPTZ'],
      ['users', 'last_login_at', 'TIMESTAMPTZ'],
      ['payments', 'is_voided', 'BOOLEAN DEFAULT false'],
      ['payments', 'payer_name', 'VARCHAR(120)'],
      ['payments', 'notes', 'VARCHAR(500)'],
      ['payments', 'client_ref', 'VARCHAR(64)'],
      ['payments', 'payout_status', "VARCHAR(20) DEFAULT 'none'"],
      ['payments', 'payout_ref', 'VARCHAR(100)'],
      ['payments', 'payout_receipt', 'VARCHAR(40)'],
      ['payments', 'payout_error', 'VARCHAR(255)'],
      ['payments', 'payout_attempts', 'INTEGER DEFAULT 0'],
      ['payments', 'payout_last_attempt_at', 'TIMESTAMPTZ'],
      ['agents', 'office_location', 'VARCHAR(120)'],
      ['agents', 'reminder_template_partial', 'TEXT'],
      ['agents', 'id_number', 'VARCHAR(20)'],
      ['agents', 'kra_pin', 'VARCHAR(20)'],
      ['agents', 'payout_bank', 'VARCHAR(40)'],
      ['agents', 'payout_paybill', 'VARCHAR(10)'],
      ['agents', 'payout_account', 'VARCHAR(40)'],
      ['agents', 'payout_account_name', 'VARCHAR(120)'],
      ['agents', 'reminder_name', 'VARCHAR(25)'],
      ['properties', 'pay_code', 'VARCHAR(8)'],
      ['properties', 'rent_due_day', 'INTEGER DEFAULT 5'],
      ['properties', 'late_fee', 'INTEGER DEFAULT 0'],
      ['properties', 'water_billing', "VARCHAR(10) DEFAULT 'none'"],
      ['properties', 'water_rate', 'INTEGER DEFAULT 0'],
      ['properties', 'electricity_billing', "VARCHAR(10) DEFAULT 'none'"],
      ['properties', 'electricity_rate', 'INTEGER DEFAULT 0'],
      ['properties', 'service_charge', 'INTEGER DEFAULT 0'],
      ['suspense_payments', 'raw', 'JSONB'],
      ['suspense_payments', 'forward_status', 'VARCHAR(12)'],
      ['suspense_payments', 'forward_attempts', 'INTEGER DEFAULT 0'],
      ['suspense_payments', 'forwarded_at', 'TIMESTAMPTZ'],
      ['suspense_payments', 'forward_error', 'VARCHAR(255)'],
      ['users', 'token_version', 'INTEGER DEFAULT 0'],
      ['users', 'failed_logins', 'INTEGER DEFAULT 0'],
      ['users', 'locked_until', 'TIMESTAMPTZ'],
      ['users', 'must_change_password', 'BOOLEAN DEFAULT false'],
      ['payments', 'fee_sweep_id', 'UUID'],
      // Payouts: Safaricom's charge deducted, large shares sent in parts
      ['payments', 'payout_done', 'INTEGER DEFAULT 0'],
      ['payments', 'payout_charge', 'INTEGER DEFAULT 0'],
      ['payments', 'payout_part', 'INTEGER'],
      ['payments', 'payout_part_charge', 'INTEGER'],
      ['payments', 'payout_via', 'VARCHAR(10)'],
      ['payments', 'payout_batch_id', 'UUID'],
      // Prepaid (token) electricity
      ['units', 'electricity_meter', 'VARCHAR(20)'],
      ['units', 'electricity_token', 'BOOLEAN DEFAULT false'],
    ]
    for (const [table, column, type] of columns) {
      await q(`ALTER TABLE IF EXISTS "${S}"."${table}" ADD COLUMN IF NOT EXISTS "${column}" ${type}`)
    }

    await sequelize.sync({ force: false })

    // Key/value store with expiry (stands in for Redis when REDIS_URL is unset)
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS "${S}"."kv_store" (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        expires_at TIMESTAMPTZ
      )`)

    // Token for the database scheduler (pg_cron) to call /api/cron/*. Created
    // once here and read by the cron jobs from this table, so it never needs
    // to be copied anywhere.
    await sequelize.query(
      `INSERT INTO "${S}"."kv_store" (key, value) VALUES ('cron_token', :token)
       ON CONFLICT (key) DO NOTHING`,
      { replacements: { token: crypto.randomBytes(32).toString('hex') } },
    )

    // Enum values added to models after the type was first created
    for (const model of Object.values(sequelize.models)) {
      const table = model.getTableName() as unknown as string | { tableName: string }
      const tableName = typeof table === 'string' ? table : table.tableName
      for (const [field, attr] of Object.entries(model.getAttributes())) {
        const values = (attr.type as { values?: string[] })?.values
        if (!Array.isArray(values) || (attr.type as { key?: string }).key !== 'ENUM') continue
        const column = (attr as { field?: string }).field ?? field
        const typeName = `enum_${tableName}_${column}`
        for (const v of values) {
          await sequelize
            .query(`ALTER TYPE "${S}"."${typeName}" ADD VALUE IF NOT EXISTS '${v.replace(/'/g, "''")}'`)
            .catch((e: Error) => logger.warn(`Enum patch skipped (${typeName}): ${e.message}`))
        }
      }
    }

    // ── After sync: indexes the models can't express
    // One automatic charge of each kind per tenant per month (makes the
    // monthly billing run safe to repeat).
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_one_per_month ON "${S}"."charges" (tenant_id, type, year, month)
              WHERE type IN ('rent','water','electricity','service','penalty')`)
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_one_opening ON "${S}"."charges" (tenant_id) WHERE type = 'opening'`)
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_one_deposit ON "${S}"."charges" (tenant_id) WHERE type = 'deposit'`)
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS payments_client_ref ON "${S}"."payments" (agent_id, client_ref) WHERE client_ref IS NOT NULL`)
    // Safaricom sends the payer as a 64-character hash now: the column must hold it
    await q(`ALTER TABLE "${S}"."payments" ALTER COLUMN payer_phone TYPE VARCHAR(80)`)
    // One pay code = one building: the account KA27A20 can never point to two properties
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS properties_pay_code_unique ON "${S}"."properties" (pay_code) WHERE pay_code IS NOT NULL`)
    await q(`CREATE INDEX IF NOT EXISTS payments_fee_sweep ON "${S}"."payments" (fee_sweep_id) WHERE platform_fee > 0`)
    await q(`CREATE INDEX IF NOT EXISTS payments_tenant ON "${S}"."payments" (tenant_id) WHERE is_voided IS NOT TRUE`)
    await q(`CREATE INDEX IF NOT EXISTS tenants_lease_end ON "${S}"."tenants" (lease_end) WHERE is_active`)
    await q(`CREATE INDEX IF NOT EXISTS owners_agent ON "${S}"."owners" (agent_id)`)
    await q(`CREATE INDEX IF NOT EXISTS unit_type_groups_property ON "${S}"."unit_type_groups" (property_id)`)
    await q(`CREATE INDEX IF NOT EXISTS maintenance_property ON "${S}"."maintenance_items" (property_id)`)
    await q(`CREATE INDEX IF NOT EXISTS reminder_logs_tenant_created ON "${S}"."reminder_logs" (tenant_id, created_at)`)
    await q(`CREATE INDEX IF NOT EXISTS owner_reports_property ON "${S}"."owner_reports" (property_id, year, month)`)
    await q(`CREATE INDEX IF NOT EXISTS stk_requests_checkout ON "${S}"."stk_requests" (checkout_request_id)`)

    // The platform fee applies to paybill money only: clear it from payments
    // the agent recorded by hand (cash, bank) before this rule existed
    await q(`UPDATE "${S}"."payments" SET platform_fee = 0, agent_amount = gross_amount
              WHERE payout_status = 'none' AND platform_fee <> 0`)

    // Every property needs a pay code (tenants type it as the M-Pesa account)
    const { assignMissingPayCodes } = await import('../services/payCode')
    await assignMissingPayCodes()

    logger.info('Database synchronized')
  } catch (error) {
    logger.error('Database sync failed:', error)
    throw error
  }
}
