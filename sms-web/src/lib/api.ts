import axios, { AxiosError } from 'axios'

export const API_URL = (import.meta.env.VITE_API_URL || 'https://nexgen-sms-api.vercel.app').replace(/\/+$/, '')

export const api = axios.create({ baseURL: API_URL, timeout: 30_000 })

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('sms_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

api.interceptors.response.use(
  (res) => res,
  (err: AxiosError) => {
    const url = err.config?.url ?? ''
    const body = err.response?.data as { code?: string } | undefined
    if (err.response?.status === 403 && body?.code === 'PASSWORD_CHANGE_REQUIRED') {
      // Remember it, so the app keeps the user on the password screen until it is changed
      try {
        const u = JSON.parse(localStorage.getItem('sms_user') ?? 'null')
        if (u && !u.mustChangePassword) localStorage.setItem('sms_user', JSON.stringify({ ...u, mustChangePassword: true }))
      } catch { /* ignore */ }
      if (!location.pathname.startsWith('/settings')) location.href = '/settings#password'
    }
    if (err.response?.status === 401 && !url.includes('/api/auth/')) {
      localStorage.removeItem('sms_token')
      localStorage.removeItem('sms_user')
      // Saved records belong to the session that ended
      void import('./offline').then((m) => m.clearLocalData()).finally(() => {
        if (!location.pathname.startsWith('/login')) location.href = '/login?expired=1'
      })
    }
    return Promise.reject(err)
  },
)

/** A readable message from any API error. */
export function errorMessage(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  const e = err as AxiosError<{ message?: string; errors?: Array<{ message: string }> }>
  if (e?.code === 'ECONNABORTED') return 'The server took too long to respond. Try again.'
  if (e?.message === 'Network Error') return 'No connection. Check your internet and try again.'
  const data = e?.response?.data
  const first = data?.errors?.[0] as string | { message?: string } | undefined
  const detail = typeof first === 'string' ? first : first?.message
  if (detail) return detail
  if (data?.message) return data.message
  return fallback
}

/** GET returning the `data` field of the response. */
export async function get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  const res = await api.get<{ data: T }>(url, { params })
  return res.data.data
}
export async function post<T>(url: string, body?: unknown): Promise<T> {
  const res = await api.post<{ data: T }>(url, body)
  return res.data.data
}
export async function patch<T>(url: string, body?: unknown): Promise<T> {
  const res = await api.patch<{ data: T }>(url, body)
  return res.data.data
}
export async function del(url: string): Promise<void> {
  await api.delete(url)
}

/** Downloads a file from the API with the session token. */
export async function fetchBlob(url: string): Promise<{ blob: Blob; filename: string }> {
  const res = await api.get(url, { responseType: 'blob' })
  const cd = String(res.headers['content-disposition'] ?? '')
  const match = cd.match(/filename="?([^";]+)"?/)
  return { blob: res.data as Blob, filename: match?.[1] ?? 'document.pdf' }
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Opens a PDF in a hidden frame and shows the print dialog. */
export function printBlob(blob: Blob) {
  const url = URL.createObjectURL(blob)
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  frame.src = url
  frame.onload = () => {
    try {
      frame.contentWindow?.focus()
      frame.contentWindow?.print()
    } catch {
      window.open(url, '_blank')
    }
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url) }, 60_000)
  }
  document.body.appendChild(frame)
}

/** GET for paged lists: `{ data, meta }`. */
export async function getPaged<T>(url: string, params?: Record<string, unknown>): Promise<{ rows: T[]; meta: { page: number; pageSize: number; total: number } }> {
  const res = await api.get<{ data: T[]; meta: { page: number; pageSize: number; total: number } }>(url, { params })
  return { rows: res.data.data, meta: res.data.meta }
}
