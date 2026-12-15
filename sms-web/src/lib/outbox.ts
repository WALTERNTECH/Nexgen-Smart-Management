import { createStore, del, entries, set } from 'idb-keyval'
import { useSyncExternalStore } from 'react'
import { isAxiosError } from 'axios'
import { api, errorMessage } from './api'

/**
 * Payments recorded on this computer while offline (or when the server could
 * not be reached). They wait here, in the computer's own storage, and are sent
 * as soon as the connection is back. Each carries a key, so a payment that is
 * sent twice (a dropped connection mid-sync) is still saved only once.
 *
 * Kept apart from the cached records, so signing out never loses one: it
 * syncs the next time the same person signs in on this computer.
 */
const store = createStore('nexgen-outbox', 'payments')

export interface PaymentBody {
  unit_id: string; tenant_id?: string; gross_amount: number; month: number; year: number
  payment_method: string; mpesa_receipt?: string; notes?: string
}
export interface QueuedPayment {
  id: string
  userId: string
  receivedAt: string
  body: PaymentBody
  label: { property: string; propertyId: string; unit: string; tenant: string }
  status: 'waiting' | 'syncing' | 'failed'
  error?: string
}

let items: QueuedPayment[] = []
let loaded = false
const listeners = new Set<() => void>()
const emit = () => { items = [...items]; listeners.forEach((l) => l()) }

async function load() {
  try {
    const all = await entries<string, QueuedPayment>(store)
    items = all.map(([, v]) => ({ ...v, status: v.status === 'syncing' ? 'waiting' : v.status }))
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
  } catch { items = [] }
  loaded = true
  emit()
}
void load()

export function newPaymentId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

async function save(p: QueuedPayment) {
  await set(p.id, p, store)
  const i = items.findIndex((x) => x.id === p.id)
  if (i >= 0) items[i] = p; else items.push(p)
  emit()
}
async function drop(id: string) {
  await del(id, store)
  items = items.filter((x) => x.id !== id)
  emit()
}

/** Keep a payment on this computer. Pass the id and time of a send that got no answer, so it can't be saved twice. */
export async function queuePayment(userId: string, body: PaymentBody, label: QueuedPayment['label'], id = newPaymentId(), receivedAt = new Date().toISOString()): Promise<QueuedPayment> {
  const p: QueuedPayment = { id, userId, receivedAt, body, label, status: 'waiting' }
  await save(p)
  return p
}

export const discardPayment = (id: string) => drop(id)

export async function retryPayment(id: string) {
  const p = items.find((x) => x.id === id)
  if (p) await save({ ...p, status: 'waiting', error: undefined })
}

/** True when the request never got an answer: keep it and try later. */
export function isNetworkFailure(err: unknown): boolean {
  if (!isAxiosError(err)) return false
  const s = err.response?.status
  return !err.response || s === 408 || s === 429 || (s !== undefined && s >= 500)
}

let running: Promise<number> | null = null

/** Sends this user's waiting payments, oldest first. Returns how many were saved. */
export function syncPayments(userId: string): Promise<number> {
  if (running) return running
  running = (async () => {
    if (!loaded) await load()
    let saved = 0
    for (const p of items.filter((x) => x.userId === userId && x.status === 'waiting')) {
      if (!navigator.onLine) break
      await save({ ...p, status: 'syncing' })
      try {
        await api.post('/api/payments/manual', { ...p.body, client_ref: p.id, received_at: p.receivedAt })
        await drop(p.id)
        saved++
      } catch (err) {
        if (isNetworkFailure(err) || (isAxiosError(err) && err.response?.status === 401)) {
          // No answer, or signed out: leave it waiting and stop for now
          await save({ ...p, status: 'waiting' })
          break
        }
        // The server refused it (tenant moved out, receipt already used…): needs a person
        await save({ ...p, status: 'failed', error: errorMessage(err) })
      }
    }
    return saved
  })().finally(() => { running = null })
  return running
}

function subscribe(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb) } }
const snapshot = () => items

/** This user's payments still on this computer. */
export function useOutbox(userId: string | undefined): QueuedPayment[] {
  const all = useSyncExternalStore(subscribe, snapshot, snapshot)
  return userId ? all.filter((p) => p.userId === userId) : []
}
