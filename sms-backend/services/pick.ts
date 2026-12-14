/**
 * Copies only the listed keys that are present. Update endpoints use it so a
 * request body can't change ids, ownership links (agent_id, property_id …) or
 * password hashes.
 */
export function pick<T extends object, K extends string>(
  source: T | null | undefined,
  keys: readonly K[],
): Partial<Record<K, unknown>> {
  const out: Partial<Record<K, unknown>> = {}
  if (!source) return out
  for (const k of keys) {
    const v = (source as Record<string, unknown>)[k]
    if (v !== undefined) out[k] = v
  }
  return out
}
