import { PlatformSetting } from '@models/index'

/**
 * Settings the admin enters in the console (email, SMS, …), kept in
 * platform_settings. Read through a short cache so a busy server does not
 * query them on every message; saving clears this instance's copy at once.
 */
const TTL_MS = 30_000
const cache = new Map<string, { at: number; value: Record<string, unknown> }>()

export async function readSetting<T extends object>(key: string): Promise<Partial<T>> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as Partial<T>
  const row = await PlatformSetting.findByPk(key)
  const value = (row?.value ?? {}) as Record<string, unknown>
  cache.set(key, { at: Date.now(), value })
  return value as Partial<T>
}

export async function writeSetting(key: string, value: object, userId?: string | null): Promise<void> {
  await PlatformSetting.upsert({ key, value: value as Record<string, unknown>, updated_by: userId ?? null })
  cache.delete(key)
}
