import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { clear, createStore, del, get, set } from 'idb-keyval'
import { useSyncExternalStore } from 'react'

/**
 * Keeps what the app has loaded in this computer's own storage (IndexedDB),
 * so it opens instantly with the last data, works for reading when the
 * internet drops, and only fetches what changed. Cleared on sign-out, so a
 * shared office computer never shows one agent's records to the next.
 */
const store = createStore('nexgen-agent', 'query-cache')

export const persister = createAsyncStoragePersister({
  storage: {
    getItem: (key) => get<string>(key, store).then((v) => v ?? null),
    setItem: (key, value) => set(key, value, store),
    removeItem: (key) => del(key, store),
  },
  key: 'nexgen-cache',
  throttleTime: 1500,
})

/** Saved data is kept for a week; a new app version starts fresh. */
export const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000
export const CACHE_BUSTER = 'v2'

export async function clearLocalData(): Promise<void> {
  try { await clear(store) } catch { /* storage unavailable */ }
}

/** Asks the browser not to evict our saved data when the disk gets full. */
export function keepStorage(): void {
  try { void navigator.storage?.persist?.() } catch { /* not supported */ }
}

function subscribe(cb: () => void) {
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => { window.removeEventListener('online', cb); window.removeEventListener('offline', cb) }
}
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true)
}
