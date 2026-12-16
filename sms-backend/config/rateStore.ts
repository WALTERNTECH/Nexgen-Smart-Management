import type { Store, Options, IncrementResponse } from 'express-rate-limit'
import { sequelize, DB_SCHEMA } from './db'

/**
 * Rate-limit counts kept in Postgres (kv_store), so every server instance
 * shares them. On Vercel each instance has its own memory, so an in-memory
 * count could be dodged by landing on another instance. One atomic upsert per
 * request; a new window starts when the old one has expired.
 */
export class PgRateStore implements Store {
  windowMs = 60_000
  prefix: string
  localKeys = false

  constructor(prefix: string) {
    this.prefix = `rl:${prefix}:`
  }

  init(options: Options): void {
    this.windowMs = options.windowMs
  }

  async increment(key: string): Promise<IncrementResponse> {
    const KV = `"${DB_SCHEMA}"."kv_store"`
    const [rows] = await sequelize.query(`
      INSERT INTO ${KV} AS kv (key, value, expires_at)
      VALUES (:key, '1', now() + make_interval(secs => :secs))
      ON CONFLICT (key) DO UPDATE SET
        value = CASE WHEN kv.expires_at IS NULL OR kv.expires_at <= now() THEN '1' ELSE ((kv.value)::int + 1)::text END,
        expires_at = CASE WHEN kv.expires_at IS NULL OR kv.expires_at <= now() THEN now() + make_interval(secs => :secs) ELSE kv.expires_at END
      RETURNING value, expires_at`,
      { replacements: { key: this.prefix + key, secs: this.windowMs / 1000 } })
    const row = (rows as Array<{ value: string; expires_at: Date }>)[0]
    return { totalHits: Number(row?.value ?? 1), resetTime: row?.expires_at ? new Date(row.expires_at) : undefined }
  }

  async decrement(key: string): Promise<void> {
    await sequelize.query(
      `UPDATE "${DB_SCHEMA}"."kv_store" SET value = GREATEST((value)::int - 1, 0)::text WHERE key = :key AND expires_at > now()`,
      { replacements: { key: this.prefix + key } })
  }

  async resetKey(key: string): Promise<void> {
    await sequelize.query(`DELETE FROM "${DB_SCHEMA}"."kv_store" WHERE key = :key`, { replacements: { key: this.prefix + key } })
  }
}
