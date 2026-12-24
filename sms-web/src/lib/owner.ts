import axios, { AxiosError } from 'axios'
import { create } from 'zustand'
import { API_URL } from './api'

/** The landlord's session is separate from an agent's: same website, different door. */
const KEY = 'sms_owner_token', WHO = 'sms_owner'
export interface PortalOwner { id: string; fullName: string; phone: string; email: string | null }
export interface OwnerSession { accessToken: string; owner: PortalOwner }

const saved = (): PortalOwner | null => { try { return JSON.parse(localStorage.getItem(WHO) ?? 'null') } catch { return null } }

export const useOwner = create<{ token: string | null; owner: PortalOwner | null; enter: (s: OwnerSession) => void; leave: () => void }>((set) => ({
  token: localStorage.getItem(KEY), owner: saved(),
  enter: (s) => { localStorage.setItem(KEY, s.accessToken); localStorage.setItem(WHO, JSON.stringify(s.owner)); set({ token: s.accessToken, owner: s.owner }) },
  leave: () => { localStorage.removeItem(KEY); localStorage.removeItem(WHO); set({ token: null, owner: null }) },
}))

const client = axios.create({ baseURL: `${API_URL}/api/owner-auth`, timeout: 30_000 })
client.interceptors.request.use((c) => { const t = useOwner.getState().token; if (t) c.headers.Authorization = `Bearer ${t}`; return c })
client.interceptors.response.use((r) => r, (e: AxiosError) => {
  // The password was changed, or the session is over
  if (e.response?.status === 401 && useOwner.getState().token) useOwner.getState().leave()
  return Promise.reject(e)
})
export const ownerGet = async <T,>(url: string, params?: Record<string, unknown>): Promise<T> => (await client.get<{ data: T }>(url, { params })).data.data
export const ownerPost = async <T,>(url: string, body: unknown): Promise<T> => (await client.post<{ data: T }>(url, body)).data.data

export type Status = 'paid' | 'partial' | 'unpaid' | 'vacant'
export interface Summary { total_units: number; paid: number; partial: number; unpaid: number; vacant: number; total_expected: number; total_collected: number; total_arrears: number }
export interface OwnerPayment { id: string; amount: number; at: string; method: string; receipt: string | null; property: string; property_id: string; unit: string; tenant: string | null }
export interface Live {
  version: string; period: { year: number; month: number }
  totals: { expected: number; collected: number; arrears: number; units: number; vacant: number; paid: number; partial: number; unpaid: number }
  properties: Array<Summary & { id: string; name: string; location: string }>
  latest: OwnerPayment[]
  agent: { name: string | null; phone: string | null; email: string | null }
}
export interface OwnerBuilding {
  version: string; property: { id: string; name: string; location: string }; summary: Summary
  units: Array<{ id: string; unit: string; type: string; status: Status; tenant: string | null; due: number; paid: number; balance: number; last_paid_at: string | null; moving_out: string | null }>
  money: { collected: number; fees: number; expenses: number; net: number }
  expenses: Array<{ description: string; unit: string | null; amount: number }>
  payments: OwnerPayment[]
}
