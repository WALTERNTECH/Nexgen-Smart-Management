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

    await sequelize.sync({ force: false })

    // Key/value store with expiry (stands in for Redis when REDIS_URL is unset)
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS "${DB_SCHEMA}"."kv_store" (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        expires_at TIMESTAMPTZ
      )`)

    // Token for the database scheduler (pg_cron) to call /api/cron/*. Created
    // once here and read by the cron jobs from this table, so it never needs
    // to be copied anywhere.
    await sequelize.query(
      `INSERT INTO "${DB_SCHEMA}"."kv_store" (key, value) VALUES ('cron_token', :token)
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
            .query(`ALTER TYPE "${DB_SCHEMA}"."${typeName}" ADD VALUE IF NOT EXISTS '${v.replace(/'/g, "''")}'`)
            .catch((e: Error) => logger.warn(`Enum patch skipped (${typeName}): ${e.message}`))
        }
      }
    }

    // Columns that Sequelize sync does not add to existing tables
    const patches = [
      `ALTER TABLE IF EXISTS "tenants" ADD COLUMN IF NOT EXISTS "password_hash" VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "tenants" ADD COLUMN IF NOT EXISTS "must_change_password" BOOLEAN DEFAULT true`,
      `ALTER TABLE IF EXISTS "tenants" ADD COLUMN IF NOT EXISTS "last_login_at" TIMESTAMPTZ`,
      `ALTER TABLE IF EXISTS "owners" ADD COLUMN IF NOT EXISTS "password_hash" VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "owners" ADD COLUMN IF NOT EXISTS "must_change_password" BOOLEAN DEFAULT true`,
      `ALTER TABLE IF EXISTS "owners" ADD COLUMN IF NOT EXISTS "last_login_at" TIMESTAMPTZ`,
      `ALTER TABLE IF EXISTS "payments" ADD COLUMN IF NOT EXISTS "is_voided" BOOLEAN DEFAULT false`,
      `ALTER TABLE IF EXISTS "payments" ADD COLUMN IF NOT EXISTS "void_reason" VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "deactivation_reason" TEXT`,
      `ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "deactivated_by" UUID`,
      `ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "deactivated_at" TIMESTAMPTZ`,
      `ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "last_login_at" TIMESTAMPTZ`,
      `ALTER TABLE IF EXISTS "payments" ADD COLUMN IF NOT EXISTS "b2c_status" VARCHAR(20) DEFAULT 'pending'`,
      `ALTER TABLE IF EXISTS "payments" ADD COLUMN IF NOT EXISTS "intasend_ref" VARCHAR(100)`,
      `ALTER TABLE IF EXISTS "payments" ADD COLUMN IF NOT EXISTS "b2c_attempts" INTEGER DEFAULT 0`,
      `ALTER TABLE IF EXISTS "payments" ADD COLUMN IF NOT EXISTS "b2c_last_attempt_at" TIMESTAMPTZ`,
    ].map(sql => sql.replace(/TABLE IF EXISTS "(\w+)"/, `TABLE IF EXISTS "${DB_SCHEMA}"."$1"`))
    for (const sql of patches) {
      await sequelize.query(sql).catch((e: Error) => logger.warn('Patch skipped: ' + e.message))
    }

    logger.info('Database synchronized')
  } catch (error) {
    logger.error('Database sync failed:', error)
    throw error
  }
}
