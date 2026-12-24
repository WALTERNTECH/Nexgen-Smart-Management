import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Zap } from 'lucide-react'
import { api, errorMessage, post } from '../lib/api'
import type { ReadingSheet } from '../lib/types'
import { kes } from '../lib/format'
import { Button, Card, Field, Input, Modal, MoneyInput } from './ui'

type Row = ReadingSheet['units'][number]

/**
 * Electricity meter numbers for a building. Tenants on prepaid tokens buy
 * against their own meter, so nothing is billed; when the agent buys tokens
 * for one of them, "Bill tokens" puts the cost on that tenant's account.
 */
export function TokenMeters({ sheet, propertyId }: { sheet: ReadingSheet; propertyId: string }) {
  const qc = useQueryClient()
  const whole = sheet.billing === 'token'
  const [rows, setRows] = useState<Record<string, { meter: string; token: boolean }>>({})
  const [bill, setBill] = useState<Row | null>(null)
  const saved = useMemo(() => Object.fromEntries(sheet.units.map((u) => [u.unit_id, { meter: u.meter ?? '', token: u.token }])), [sheet])
  useEffect(() => setRows(saved), [saved])
  const changed = sheet.units.filter((u) => {
    const a = rows[u.unit_id], b = saved[u.unit_id]
    return a && b && (a.meter !== b.meter || a.token !== b.token)
  })
  const refresh = () => { for (const k of ['readings', 'board', 'overview', 'tenants', 'tenant', 'tenant-months', 'statement', 'property', 'properties']) qc.invalidateQueries({ queryKey: [k] }) }
  const save = useMutation({
    mutationFn: () => api.put(`/api/units/property/${propertyId}/meters`, {
      units: changed.map((u) => ({ unit_id: u.unit_id, electricity_meter: rows[u.unit_id].meter, ...(whole ? {} : { electricity_token: rows[u.unit_id].token }) })),
    }),
    onSuccess: () => { toast.success('Meters saved'); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const set = (id: string, v: Partial<{ meter: string; token: boolean }>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...v } }))
  return (
    <>
      <Card pad={false} title={whole ? 'Token meters' : 'Units on prepaid tokens'}>
        <p className="border-b border-ink-100 px-4 py-3.5 text-[13.5px] text-ink-600 sm:px-5">
          {whole
            ? 'Tenants here buy their own tokens, so electricity is not on their bill. Save each meter number to have it at hand and on the lease.'
            : 'Tick any unit where the tenant buys their own tokens. Electricity is then left off that tenant’s bill.'}
        </p>
        <div className="divide-y divide-ink-100">
          {sheet.units.map((u) => {
            const r = rows[u.unit_id] ?? { meter: '', token: false }
            return (
              <div key={u.unit_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 sm:grid-cols-[64px_minmax(0,1fr)_170px_auto_104px] sm:px-5">
                <div className="font-semibold">{u.unit_number}</div>
                <div className="truncate text-right text-[13.5px] text-ink-600 sm:text-left">{u.tenant?.name ?? <span className="text-ink-400">Vacant</span>}</div>
                <Input aria-label={`Meter number for ${u.unit_number}`} inputMode="numeric" className="col-span-2 h-10 font-mono sm:col-span-1" placeholder="Meter number" value={r.meter} maxLength={24}
                  onChange={(e) => set(u.unit_id, { meter: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') })} />
                {whole ? <span className="hidden sm:block" /> : (
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-[13.5px] text-ink-700">
                    <input type="checkbox" className="h-4 w-4 accent-ink-900" checked={r.token} onChange={(e) => set(u.unit_id, { token: e.target.checked })} />Buys tokens
                  </label>
                )}
                <div className="text-right">{u.tenant && u.token && <Button size="sm" variant="secondary" onClick={() => setBill(u)}>Bill tokens</Button>}</div>
              </div>
            )
          })}
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-ink-200 px-4 py-4 sm:px-5">
          {changed.length > 0 && <span className="text-[13.5px] text-ink-500">{changed.length} not saved</span>}
          <Button loading={save.isPending} disabled={!changed.length} onClick={() => save.mutate()}>Save meters</Button>
        </div>
      </Card>
      <BillTokens unit={bill} onClose={() => setBill(null)} onDone={refresh} />
    </>
  )
}

function BillTokens({ unit, onClose, onDone }: { unit: Row | null; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => { if (unit) { setAmount(''); setNote('') } }, [unit])
  const add = useMutation({
    mutationFn: () => post('/api/billing/charges', { tenant_id: unit!.tenant!.id, amount: Number(amount), description: `Electricity tokens${note.trim() ? `: ${note.trim()}` : ''}` }),
    onSuccess: () => { toast.success(`${kes(Number(amount))} added to ${unit!.tenant!.name}’s account`); onDone(); onClose() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (!unit?.tenant) return null
  return (
    <Modal open onClose={onClose} title={`Bill tokens to ${unit.tenant.name}`} subtitle={`Unit ${unit.unit_number}${unit.meter ? ` · meter ${unit.meter}` : ''}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={<Zap className="h-4 w-4" />} disabled={!(Number(amount) >= 1)} loading={add.isPending} onClick={() => add.mutate()}>Add to account</Button></>}>
      <div className="space-y-4">
        <p className="text-[14px] text-ink-600">Use this when you bought tokens for the tenant and they will pay you back with the rent.</p>
        <Field label="Amount paid for the tokens"><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
        <Field label="Note" optional hint="Shown on the tenant’s statement"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={80} placeholder="e.g. 45 units, 12 December" /></Field>
      </div>
    </Modal>
  )
}
