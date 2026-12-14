export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export function kes(n: number | string | null | undefined): string {
  const v = Math.round(Number(n ?? 0))
  return `KES ${v.toLocaleString('en-KE')}`
}

export function num(n: number | string | null | undefined): string {
  return Math.round(Number(n ?? 0)).toLocaleString('en-KE')
}

/** "2026-12" for the current month in Nairobi. */
export function thisMonth(): string {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Nairobi' }))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return `${MONTHS[m - 1]} ${y}`
}

export function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(y, m - 1 + by, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function date(v: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  if (!v) return '—'
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-KE', opts)
}

export function dateTime(v: string | Date | null | undefined): string {
  if (!v) return '—'
  return new Date(v).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function today(): string {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Nairobi' }))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Kenyan mobile: returns +2547XXXXXXXX / +2541XXXXXXXX or null. */
export function toKePhone(input: string): string | null {
  const d = String(input ?? '').replace(/\D/g, '')
  let local = d
  if (local.startsWith('254')) local = local.slice(3)
  if (local.startsWith('0')) local = local.slice(1)
  return /^[71]\d{8}$/.test(local) ? `+254${local}` : null
}

/** "+254712345678" → "712 345 678" for display in the +254 field. */
export function localDigits(phone: string | null | undefined): string {
  if (!phone) return ''
  const d = phone.replace(/\D/g, '')
  return d.startsWith('254') ? d.slice(3) : d.replace(/^0/, '')
}

export function prettyPhone(phone: string | null | undefined): string {
  const d = localDigits(phone)
  if (d.length !== 9) return phone ?? '—'
  return `+254 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`
}

export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const s = String(v ?? '')
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** "1 property", "3 properties" */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}
