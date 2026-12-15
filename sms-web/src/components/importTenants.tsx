import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Download, FileUp } from 'lucide-react'
import { errorMessage, post } from '../lib/api'
import { useProperties } from '../lib/queries'
import { downloadCsv, plural } from '../lib/format'
import { Button, Field, Modal, Select } from './ui'
import { useRefreshMoney } from './forms'

type Row = Record<string, string>
type Result = { created: number; ready: number; errors: Array<{ row: number; unit: string; message: string }> }

/** RFC 4180-ish CSV: quoted fields, doubled quotes, CRLF, Excel's BOM. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  const s = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((v) => v.trim())) out.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((v) => v.trim())) out.push(row)
  return out
}

// Spreadsheet headings people actually use → our field names
const HEADERS: Record<string, string> = {
  unit: 'unit', unitnumber: 'unit', unitno: 'unit', house: 'unit', houseno: 'unit', door: 'unit', room: 'unit',
  name: 'full_name', fullname: 'full_name', tenant: 'full_name', tenantname: 'full_name',
  phone: 'phone', phonenumber: 'phone', mobile: 'phone', tel: 'phone', telephone: 'phone',
  email: 'email', emailaddress: 'email',
  id: 'national_id', idnumber: 'national_id', idno: 'national_id', nationalid: 'national_id', passport: 'national_id',
  movein: 'lease_start', moveindate: 'lease_start', leasestart: 'lease_start', startdate: 'lease_start', start: 'lease_start',
  leaseend: 'lease_end', enddate: 'lease_end', end: 'lease_end',
  deposit: 'deposit_amount', depositamount: 'deposit_amount',
  depositpaid: 'deposit_paid',
  arrears: 'opening_balance', balance: 'opening_balance', openingbalance: 'opening_balance', owes: 'opening_balance',
}

/** 15/01/2026, 2026-01-15, 15-01-2026 → 2026-01-15 (Kenyan day-first). */
function isoDate(v: string): string {
  const s = v.trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3]
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  }
  return s
}

function toRows(table: string[][]): Row[] {
  const [head, ...body] = table
  const keys = head.map((h) => HEADERS[h.toLowerCase().replace(/[^a-z]/g, '')] ?? '')
  return body.map((cells) => {
    const r: Row = {}
    keys.forEach((k, i) => { if (k) r[k] = (cells[i] ?? '').trim() })
    if (r.lease_start) r.lease_start = isoDate(r.lease_start)
    if (r.lease_end) r.lease_end = isoDate(r.lease_end)
    for (const k of ['deposit_amount', 'opening_balance']) if (r[k] !== undefined) r[k] = r[k].replace(/[^0-9.]/g, '')
    return r
  })
}

const asBody = (rows: Row[]) => rows.map((r) => ({
  ...r,
  deposit_amount: r.deposit_amount ? Number(r.deposit_amount) : 0,
  opening_balance: r.opening_balance ? Number(r.opening_balance) : 0,
  deposit_paid: /^(y|yes|true|1|paid)$/i.test(r.deposit_paid ?? 'yes'),
}))

export function ImportTenantsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const properties = useProperties()
  const refresh = useRefreshMoney()
  const [propertyId, setPropertyId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [check, setCheck] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<number | null>(null)
  useEffect(() => { if (open) { setFile(null); setRows([]); setCheck(null); setError(null) } }, [open])
  useEffect(() => setCheck(null), [propertyId])

  const read = async (f: File | null) => {
    setFile(f); setCheck(null); setError(null); setRows([])
    if (!f) return
    if (f.size > 2 * 1024 * 1024) return setError('The file is larger than 2 MB')
    const table = parseCsv(await f.text())
    if (table.length < 2) return setError('The file has no tenant rows under the heading row')
    const parsed = toRows(table)
    if (!parsed.some((r) => r.unit) || !parsed.some((r) => r.full_name)) return setError('Could not find the Unit and Name columns. Use the template.')
    if (parsed.length > 500) return setError(`The file has ${parsed.length} rows; import at most 500 at a time (split it per property)`)
    setRows(parsed)
  }

  const dry = useMutation({
    mutationFn: () => post<Result>('/api/tenants/import', { propertyId, rows: asBody(rows), dryRun: true }),
    onSuccess: setCheck,
    onError: (e) => setError(errorMessage(e)),
  })
  const run = useMutation({
    // In batches of 100, so each request finishes well inside the server's time limit
    mutationFn: async () => {
      const all = asBody(rows)
      const total: Result = { created: 0, ready: 0, errors: [] }
      for (let i = 0; i < all.length; i += 100) {
        setDone(i)
        try {
          const r = await post<Result>('/api/tenants/import', { propertyId, rows: all.slice(i, i + 100) })
          total.created += r.created
          total.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + i })))
        } catch (e) {
          if (!total.created) throw e
          // Earlier batches are saved: report them and where it stopped
          total.errors.push({ row: i + 2, unit: '', message: `Stopped here: ${errorMessage(e)}. Rows from here on were not added — import them again.` })
          break
        }
      }
      setDone(null)
      return total
    },
    onSettled: () => setDone(null),
    onSuccess: (r) => {
      refresh()
      if (r.errors.length) { setCheck(r); toast.success(`${plural(r.created, 'tenant', 'tenants')} added; ${r.errors.length} rows need fixing`) }
      else { toast.success(`${plural(r.created, 'tenant', 'tenants')} added — rent is now billed monthly`); onClose() }
    },
    onError: (e) => setError(errorMessage(e)),
  })

  const template = () => downloadCsv('nexgen-tenants-template.csv', [
    ['Unit', 'Name', 'Phone', 'Email', 'ID number', 'Move-in date', 'Lease end', 'Deposit', 'Deposit paid', 'Arrears'],
    ['A1', 'Jane Wanjiku', '0712345678', '', '', '01/03/2026', '', '15000', 'yes', '0'],
  ])

  return (
    <Modal open={open} onClose={onClose} size="lg" title="Import tenants" subtitle="Move many tenants in at once from a spreadsheet (CSV), one property at a time."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        {check && check.ready > 0 && check.created === 0
          ? <Button loading={run.isPending} onClick={() => run.mutate()}>{done !== null ? `Adding… ${done} of ${rows.length}` : `Add ${plural(check.ready, 'tenant', 'tenants')}`}</Button>
          : <Button loading={dry.isPending} disabled={!propertyId || !rows.length} onClick={() => { setError(null); dry.mutate() }}>Check the file</Button>}
      </>}>
      <div className="space-y-4">
        <ol className="list-decimal space-y-1 pl-5 text-[13.5px] text-ink-700">
          <li>Download the template and fill one row per tenant (Excel: Save As → CSV).</li>
          <li>Units must already exist in the property and be vacant. Every tenant needs a deposit amount.</li>
          <li>Check the file, fix any rows we flag, then add the tenants.</li>
        </ol>
        <Button size="sm" variant="secondary" icon={<Download className="h-4 w-4" />} onClick={template}>Download template</Button>
        <Field label="Property">
          <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
            <option value="">Choose property</option>
            {properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-ink-200 px-6 py-7 text-center hover:border-ink-400">
          <FileUp className="h-6 w-6 text-ink-500" />
          <span className="text-[14px] font-semibold text-ink-800">{file ? file.name : 'Choose the CSV file'}</span>
          {rows.length > 0 && <span className="text-[12.5px] text-ink-500">{plural(rows.length, 'row', 'rows')} found</span>}
          <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void read(e.target.files?.[0] ?? null)} />
        </label>
        {check && (
          <div className="space-y-2">
            <div className="rounded-xl bg-ink-50 px-3.5 py-2.5 text-[13.5px] text-ink-800">
              {check.created > 0 ? `${plural(check.created, 'tenant', 'tenants')} added.` : `${plural(check.ready, 'row is', 'rows are')} ready.`}
              {check.errors.length > 0 && ` ${plural(check.errors.length, 'row needs', 'rows need')} fixing${check.created === 0 && check.ready > 0 ? ' — they are skipped if you go ahead' : ''}.`}
            </div>
            {check.errors.length > 0 && (
              <ul className="max-h-56 divide-y divide-ink-100 overflow-y-auto rounded-xl border border-ink-200 text-[13px]">
                {check.errors.map((e, i) => (
                  <li key={i} className="flex gap-3 px-3 py-2"><span className="w-16 shrink-0 font-semibold text-ink-500">Row {e.row}</span><span className="min-w-0"><span className="font-semibold">{e.unit || '—'}</span>: {e.message}</span></li>
                ))}
              </ul>
            )}
          </div>
        )}
        {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
      </div>
    </Modal>
  )
}
