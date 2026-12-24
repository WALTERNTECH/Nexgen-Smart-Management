import { createClient, RedisClientType } from 'redis'
import { QueryTypes } from 'sequelize'
import { logger } from './logger'
import { sequelize, DB_SCHEMA } from './db'

/**
 * Small key/value store used for tokens, refresh sessions and STK lookups.
 *
 * With REDIS_URL (or REDIS_HOST) set it uses Redis. Without it — e.g. on Vercel —
 * it uses the Postgres table kv_store, created by syncDatabase().
 */

let client: RedisClientType | null = null
const usePostgres = !process.env.REDIS_URL && !process.env.REDIS_HOST

const KV = `"${DB_SCHEMA}"."kv_store"`

export async function connectRedis(): Promise<void> {
  if (usePostgres) {
    logger.info('KV store: using Postgres table kv_store (no REDIS_URL set)')
    return
  }

  const redisUrl = process.env.REDIS_URL
  if (redisUrl) {
    logger.info('Redis: connecting via REDIS_URL')
    client = createClient({ url: redisUrl }) as RedisClientType
  } else {
    logger.info('Redis: connecting via REDIS_HOST (local dev)')
    client = createClient({
      socket: {
        host: process.env.REDIS_HOST ?? 'localhost',
        port: Number(process.env.REDIS_PORT ?? 6379),
      },
      password: process.env.REDIS_PASSWORD || undefined,
    }) as RedisClientType
  }

  client.on('error', (err) => logger.error('Redis error:', err))
  client.on('connect', () => logger.info('Redis connected'))

  await client.connect()
}

export function getRedis(): RedisClientType {
  if (!client) throw new Error('Redis not initialised')
  return client
}

/** Health check that works for either backend. */
export async function kvPing(): Promise<string> {
  if (usePostgres) {
    await sequelize.query(`SELECT 1 FROM ${KV} LIMIT 1`)
    return 'postgres'
  }
  await getRedis().ping()
  return 'redis'
}

export async function redisSet(key: string, value: string, ttlSeconds?: number): Promise<void> {
  if (usePostgres) {
    const expiry = ttlSeconds ? 'now() + make_interval(secs => :ttl)' : 'NULL'
    await sequelize.query(
      `INSERT INTO ${KV} (key, value, expires_at)
       VALUES (:key, :value, ${expiry})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
      { replacements: { key, value, ttl: ttlSeconds ?? 0 } },
    )
    return
  }
  ttlSeconds
    ? await getRedis().setEx(key, ttlSeconds, value)
    : await getRedis().set(key, value)
}

export async function redisGet(key: string): Promise<string | null> {
  if (usePostgres) {
    const rows = await sequelize.query<{ value: string }>(
      `SELECT value FROM ${KV} WHERE key = :key AND (expires_at IS NULL OR expires_at > now())`,
      { replacements: { key }, type: QueryTypes.SELECT },
    )
    return rows[0]?.value ?? null
  }
  return getRedis().get(key)
}

/**
 * Adds one to a counter and returns the new count. The count starts over when
 * it expires; `ttlSeconds` is set on the first hit only. One statement, so two
 * requests at the same moment can never read the same count.
 */
export async function redisIncr(key: string, ttlSeconds: number): Promise<number> {
  if (usePostgres) {
    const rows = await sequelize.query<{ value: string }>(
      `INSERT INTO ${KV} AS kv (key, value, expires_at)
       VALUES (:key, '1', now() + make_interval(secs => :ttl))
       ON CONFLICT (key) DO UPDATE SET
         value = CASE WHEN kv.expires_at < now() THEN '1' ELSE (kv.value::int + 1)::text END,
         expires_at = CASE WHEN kv.expires_at < now() THEN EXCLUDED.expires_at ELSE kv.expires_at END
       RETURNING value`,
      { replacements: { key, ttl: ttlSeconds }, type: QueryTypes.SELECT },
    )
    return Number(rows[0].value)
  }
  const n = await getRedis().incr(key)
  if (n === 1) await getRedis().expire(key, ttlSeconds)
  return n
}

export async function redisDel(key: string): Promise<void> {
  if (usePostgres) {
    await sequelize.query(`DELETE FROM ${KV} WHERE key = :key`, { replacements: { key } })
    return
  }
  await getRedis().del(key)
}

export async function redisExists(key: string): Promise<boolean> {
  if (usePostgres) return (await redisGet(key)) !== null
  return (await getRedis().exists(key)) === 1
}

/** Removes expired keys (Postgres store only). Called from the cron endpoint. */
export async function kvPurgeExpired(): Promise<void> {
  if (!usePostgres) return
  await sequelize.query(`DELETE FROM ${KV} WHERE expires_at IS NOT NULL AND expires_at < now()`)
}

export async function redisSetJson<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
  await redisSet(key, JSON.stringify(value), ttlSeconds)
}

export async function redisGetJson<T>(key: string): Promise<T | null> {
  const raw = await redisGet(key)
  if (!raw) return null
  try { return JSON.parse(raw) as T } catch { return null }
}
export const REDIS_KEYS = {
  darajaToken: 'daraja_token',


  stkRequest: (checkoutRequestId: string) =>
    `stk_request:${checkoutRequestId}`,

  session: (id: string) =>
    `session:${id}`,

  user: (id: string) =>
    `user:${id}`,
}
