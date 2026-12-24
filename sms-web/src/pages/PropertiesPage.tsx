import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ArrowLeft, Building2, Copy, MapPin, MessageSquareText, Pencil, Plus, Trash2, UserRound } from 'lucide-react'
import { api, errorMessage, post } from '../lib/api'
import type { Property, RentTier, Unit, Utility } from '../lib/types'
import { useOwners, usePayInfo, useProperties, useProperty } from '../lib/queries'
import { cls, date, kes, plural } from '../lib/format'
import { Button, Card, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, MoneyInput, PageHeader, SearchInput, Select, Tabs } from '../components/ui'
import { OwnerModal } from '../components/forms'
import { RentBoard } from '../components/RentBoard'

const occupiedOf = (p: Property) => (p.units ?? []).filter((u) => u.status === 'occupied').length

// ── Property list ─────────────────────────────────────────────────────────

export function PropertiesPage() {
  const properties = useProperties()
  const owners = useOwners()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [owner, setOwner] = useState('')
  const [sort, setSort] = useState<'recent' | 'earliest' | 'name' | 'occupancy'>('recent')
  const adding = params.get('add') === '1'

  const list = useMemo(() => {
    const s = search.trim().toLowerCase()
    const rows = (properties.data ?? []).filter((p) =>
      (!owner || p.owner?.id === owner) && (!s || `${p.name} ${p.location} ${p.pay_code ?? ''} ${p.owner?.full_name ?? ''}`.toLowerCase().includes(s)))
    const by = {
      recent: (a: Property, b: Property) => b.created_at.localeCompare(a.created_at),
      earliest: (a: Property, b: Property) => a.created_at.localeCompare(b.created_at),
      name: (a: Property, b: Property) => a.name.localeCompare(b.name),
      occupancy: (a: Property, b: Property) => occupiedOf(b) / Math.max(b.units?.length ?? 1, 1) - occupiedOf(a) / Math.max(a.units?.length ?? 1, 1),
    }[sort]
    return [...rows].sort(by)
  }, [properties.data, search, owner, sort])

  return (
    <div>
      <PageHeader title="Properties" subtitle={plural(properties.data?.length ?? 0, 'property', 'properties')}
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setParams({ add: '1' })}>Add property</Button>} />
      <div className="mb-4 grid gap-2.5 sm:grid-cols-[1fr_200px_180px]">
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, location or code" />
        <Select value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">All owners</option>
          {owners.data?.map((o) => <option key={o.id} value={o.id}>{o.full_name}</option>)}
        </Select>
        <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="recent">Newest first</option>
          <option value="earliest">Oldest first</option>
          <option value="name">Name A–Z</option>
          <option value="occupancy">Most occupied</option>
        </Select>
      </div>
      {properties.isLoading ? <Loading /> : (properties.isError && !properties.data) ? <ErrorBox message="Could not load properties." onRetry={() => properties.refetch()} /> : list.length === 0 ? (
        <div className="card"><Empty icon={<Building2 className="h-5 w-5" />} title={properties.data?.length ? 'No properties match' : 'Add your first property'}
          text={properties.data?.length ? 'Try a different search.' : 'Set up the building, its unit types and rent, and how water and electricity are billed.'}
          action={!properties.data?.length && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setParams({ add: '1' })}>Add property</Button>} /></div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((p) => {
            const total = p.units?.length ?? 0
            const occ = occupiedOf(p)
            return (
              <Link key={p.id} to={`/properties/${p.id}`} className="card group block p-5 transition hover:border-ink-400">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-[16px] font-bold text-ink-900">{p.name}</h3>
                    <p className="mt-0.5 flex items-center gap-1 truncate text-[13px] text-ink-500"><MapPin className="h-3.5 w-3.5 shrink-0" />{p.location}</p>
                  </div>
                  <span className="shrink-0 rounded-lg bg-ink-900 px-2 py-1 font-mono text-[12px] font-bold tracking-wider text-white">{p.pay_code}</span>
                </div>
                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-ink-100"><div className="h-full bg-gold-500" style={{ width: `${total ? (occ / total) * 100 : 0}%` }} /></div>
                <div className="mt-2 flex justify-between text-[12.5px] text-ink-500"><span>{occ}/{total} occupied</span><span>Added {date(p.created_at, { month: 'short', year: 'numeric' })}</span></div>
                <div className="mt-3 flex items-center gap-1.5 border-t border-ink-100 pt-3 text-[13px] text-ink-600"><UserRound className="h-3.5 w-3.5" />{p.owner?.full_name ?? '—'}</div>
              </Link>
            )
          })}
        </div>
      )}
      <AddPropertyModal open={adding} onClose={() => setParams({})} />
    </div>
  )
}

// ── Add property ──────────────────────────────────────────────────────────

interface TierRow { name: string; rent: string; count: string; prefix: string; start: string }
const newTier = (i: number): TierRow => ({ name: i === 0 ? 'Bedsitter' : '', rent: '', count: '', prefix: String.fromCharCode(65 + i), start: '1' })

function BillingFields({ v, set }: { v: BillingValues; set: (k: keyof BillingValues, val: string) => void }) {
  const utility = (key: 'water' | 'electricity', label: string) => (
    <div className="grid gap-3 rounded-xl border border-ink-200 p-3.5 sm:grid-cols-[1.35fr_1fr]">
      <Field label={label}>
        <Select value={v[`${key}_billing`]} onChange={(e) => set(`${key}_billing`, e.target.value)}>
          <option value="none">Included in rent</option>
          <option value="flat">Fixed amount every month</option>
          <option value="metered">By meter reading</option>
          {key === 'electricity' && <option value="token">Prepaid tokens, bought by the tenant</option>}
        </Select>
      </Field>
      {v[`${key}_billing`] === 'token' && <p className="self-center text-[13px] text-ink-600">Nothing is billed. Save each unit’s meter number under Water & electricity.</p>}
      {['flat', 'metered'].includes(v[`${key}_billing`]) && (
        <Field label={v[`${key}_billing`] === 'flat' ? 'Monthly amount' : 'Price per unit'} hint={v[`${key}_billing`] === 'metered' ? (key === 'water' ? 'Per cubic metre (m³)' : 'Per kWh') : undefined}>
          <MoneyInput value={v[`${key}_rate`]} onChange={(val) => set(`${key}_rate`, val)} />
        </Field>
      )}
    </div>
  )
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Rent due by (day)" hint="Late fee applies after this day">
          <Select value={v.rent_due_day} onChange={(e) => set('rent_due_day', e.target.value)}>
            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}{[1, 21].includes(d) ? 'st' : [2, 22].includes(d) ? 'nd' : [3, 23].includes(d) ? 'rd' : 'th'}</option>)}
          </Select>
        </Field>
        <Field label="Late fee" hint="0 for none"><MoneyInput value={v.late_fee} onChange={(val) => set('late_fee', val)} /></Field>
        <Field label="Service charge" hint="Monthly, per unit"><MoneyInput value={v.service_charge} onChange={(val) => set('service_charge', val)} /></Field>
      </div>
      {utility('water', 'Water')}
      {utility('electricity', 'Electricity')}
    </div>
  )
}

interface BillingValues {
  rent_due_day: string; late_fee: string; service_charge: string
  water_billing: Utility; water_rate: string; electricity_billing: Utility; electricity_rate: string
}
const DEFAULT_BILLING: BillingValues = { rent_due_day: '5', late_fee: '', service_charge: '', water_billing: 'none', water_rate: '', electricity_billing: 'none', electricity_rate: '' }
const billingBody = (v: BillingValues) => ({
  rent_due_day: Number(v.rent_due_day), late_fee: Number(v.late_fee) || 0, service_charge: Number(v.service_charge) || 0,
  water_billing: v.water_billing, water_rate: Number(v.water_rate) || 0, electricity_billing: v.electricity_billing, electricity_rate: Number(v.electricity_rate) || 0,
})

function AddPropertyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const owners = useOwners()
  const [step, setStep] = useState(1)
  const [ownerId, setOwnerId] = useState('')
  const [addOwner, setAddOwner] = useState(false)
  const [name, setName] = useState('')
  const [location, setLocation] = useState('')
  const [tiers, setTiers] = useState<TierRow[]>([newTier(0)])
  const [billing, setBilling] = useState<BillingValues>(DEFAULT_BILLING)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) { setStep(1); setOwnerId(''); setName(''); setLocation(''); setTiers([newTier(0)]); setBilling(DEFAULT_BILLING); setError(null) }
  }, [open])

  const create = useMutation({
    mutationFn: async () => {
      const property = await post<Property>('/api/properties', { owner_id: ownerId, name: name.trim(), location: location.trim(), ...billingBody(billing) })
      for (const [i, t] of tiers.entries()) {
        await post(`/api/properties/${property.id}/rent-groups`, {
          name: t.name.trim(), rent_amount: Number(t.rent), unit_count: Number(t.count), unit_prefix: t.prefix.trim(), starting_number: Number(t.start) || 1, sort_order: i,
        })
      }
      return property
    },
    onSuccess: (p) => { toast.success(`${p.name} added`); qc.invalidateQueries({ queryKey: ['properties'] }); qc.invalidateQueries({ queryKey: ['overview'] }); onClose(); nav(`/properties/${p.id}`) },
    onError: (e) => { setError(errorMessage(e)); qc.invalidateQueries({ queryKey: ['properties'] }) },
  })

  const next = () => {
    setError(null)
    if (step === 1) {
      if (!ownerId) return setError('Choose the owner, or add a new one')
      if (name.trim().length < 2) return setError('Enter the property name')
      if (location.trim().length < 2) return setError('Enter the location')
      return setStep(2)
    }
    if (step === 2) {
      for (const t of tiers) {
        if (t.name.trim().length < 2) return setError('Name each unit type, e.g. Bedsitter, 1 Bedroom')
        if (!Number(t.rent)) return setError(`Enter the rent for ${t.name || 'each unit type'}`)
        if (!Number(t.count) || Number(t.count) > 200) return setError(`Enter how many ${t.name || 'units'} (1–200)`)
      }
      const prefixes = tiers.map((t) => t.prefix.trim().toUpperCase())
      if (new Set(prefixes).size !== prefixes.length) return setError('Give each unit type its own unit prefix (A, B, …) so unit numbers don’t repeat')
      return setStep(3)
    }
    create.mutate()
  }

  const totalUnits = tiers.reduce((s, t) => s + (Number(t.count) || 0), 0)
  const setTier = (i: number, k: keyof TierRow, v: string) => setTiers((ts) => ts.map((t, j) => (j === i ? { ...t, [k]: v } : t)))

  return (
    <>
      <Modal open={open && !addOwner} onClose={onClose} size="lg" title="Add a property" subtitle={`Step ${step} of 3 · ${['Details', 'Units & rent', 'Billing'][step - 1]}`}
        footer={<>
          {step > 1 ? <Button variant="secondary" onClick={() => setStep(step - 1)}>Back</Button> : <Button variant="secondary" onClick={onClose}>Cancel</Button>}
          <Button loading={create.isPending} onClick={next}>{step < 3 ? 'Continue' : 'Create property'}</Button>
        </>}>
        <div className="space-y-4">
          {step === 1 && (
            <>
              <Field label="Owner (landlord)">
                <div className="flex gap-2">
                  <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="flex-1">
                    <option value="">Choose owner</option>
                    {owners.data?.map((o) => <option key={o.id} value={o.id}>{o.full_name}</option>)}
                  </Select>
                  <Button variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setAddOwner(true)}>New</Button>
                </div>
              </Field>
              <Field label="Property name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
              <Field label="Location" hint="Estate, road or town"><Input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} /></Field>
            </>
          )}
          {step === 2 && (
            <>
              <p className="text-[14px] text-ink-600">Add each type of unit with its rent. Units are numbered with the prefix, e.g. A1, A2… — the tenant pays to the property code plus this number.</p>
              {tiers.map((t, i) => (
                <div key={i} className="rounded-xl border border-ink-200 p-3.5">
                  <div className="grid gap-3 sm:grid-cols-[1.4fr_1fr_.8fr]">
                    <Field label="Unit type"><Input value={t.name} onChange={(e) => setTier(i, 'name', e.target.value)} placeholder="e.g. 1 Bedroom" /></Field>
                    <Field label="Monthly rent"><MoneyInput value={t.rent} onChange={(v) => setTier(i, 'rent', v)} /></Field>
                    <Field label="How many"><Input inputMode="numeric" value={t.count} onChange={(e) => setTier(i, 'count', e.target.value.replace(/\D/g, '').slice(0, 3))} /></Field>
                  </div>
                  <div className="mt-3 grid grid-cols-[1fr_1fr_auto] items-end gap-3">
                    <Field label="Unit prefix"><Input value={t.prefix} onChange={(e) => setTier(i, 'prefix', e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 6))} /></Field>
                    <Field label="Start at"><Input inputMode="numeric" value={t.start} onChange={(e) => setTier(i, 'start', e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>
                    {tiers.length > 1 && <Button variant="ghost" onClick={() => setTiers(tiers.filter((_, j) => j !== i))} aria-label="Remove"><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                  {Number(t.count) > 0 && <p className="mt-2 text-[12.5px] text-ink-500">Units {t.prefix}{Number(t.start) || 1} to {t.prefix}{(Number(t.start) || 1) + Number(t.count) - 1}</p>}
                </div>
              ))}
              <Button variant="secondary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setTiers([...tiers, newTier(tiers.length)])}>Another unit type</Button>
              <p className="text-[13px] font-semibold text-ink-700">{totalUnits} unit{totalUnits === 1 ? '' : 's'} in total</p>
            </>
          )}
          {step === 3 && <BillingFields v={billing} set={(k, val) => setBilling((b) => ({ ...b, [k]: val }))} />}
          {error && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{error}</div>}
        </div>
      </Modal>
      <OwnerModal open={addOwner} onClose={() => setAddOwner(false)} onSaved={(o) => setOwnerId(o.id)} />
    </>
  )
}

// ── Property detail ───────────────────────────────────────────────────────

export function PropertyDetailPage() {
  const { id } = useParams()
  const q = useProperty(id)
  const pay = usePayInfo()
  const [params] = useSearchParams()
  const [tab, setTab] = useState<'board' | 'units' | 'settings'>(params.get('tab') === 'settings' ? 'settings' : 'board')
  const [textAll, setTextAll] = useState(false)
  const sendDetails = useMutation({
    mutationFn: () => post<{ sent: number; failed: number; skipped: number; remaining: number }>('/api/tenants/pay-details', { propertyId: id }),
    onSuccess: (r) => {
      setTextAll(false)
      const rest = [r.skipped && `${r.skipped} already told today`, r.failed && `${r.failed} failed`, r.remaining && `${r.remaining} left, press again to continue`].filter(Boolean).join(' · ')
      toast.success(`Sent to ${plural(r.sent, 'tenant', 'tenants')}${rest ? ` · ${rest}` : ''}`, { duration: 7000 })
    },
    onError: (e) => { setTextAll(false); toast.error(errorMessage(e)) },
  })
  if (q.isLoading) return <Loading />
  if (!q.data) {
    const notFound = (q.error as { response?: { status?: number } } | null)?.response?.status === 404
    return <ErrorBox message={notFound ? "Property not found." : "Could not load this property. Check your connection."} onRetry={notFound ? undefined : () => q.refetch()} />
  }
  const p = q.data
  const copy = () => { navigator.clipboard?.writeText(p.pay_code ?? ''); toast.success('Property code copied') }

  return (
    <div>
      <Link to="/properties" className="mb-3 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-600 hover:text-ink-900"><ArrowLeft className="h-4 w-4" />Properties</Link>
      <div className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-[24px] font-bold tracking-tight sm:text-[28px]">{p.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-500">
            <span className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{p.location}</span>
            <span className="flex items-center gap-1"><UserRound className="h-3.5 w-3.5" />{p.owner?.full_name}</span>
          </p>
        </div>
        <div className="flex items-center gap-3 rounded-2xl bg-ink-900 px-4 py-3 text-white">
          <div>
            <div className="text-[11.5px] text-ink-400">Tenants pay to {pay.data?.paybill ? `Paybill ${pay.data.paybill}` : 'the FPESA paybill'}</div>
            <div className="text-[13px]">Account: <b className="font-mono tracking-wider text-gold-400">{p.pay_code}</b> + unit number{p.units?.[0] ? <>, e.g. <b className="font-mono tracking-wider text-gold-400">{p.pay_code}{p.units[0].unit_number.toUpperCase().replace(/[^A-Z0-9]/g, '')}</b> for {p.units[0].unit_number}</> : null}</div>
          </div>
          <button onClick={copy} className="rounded-lg p-2 text-ink-300 hover:bg-white/10 hover:text-white" aria-label="Copy code"><Copy className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs value={tab} onChange={setTab} items={[{ value: 'board', label: 'Rent board' }, { value: 'units', label: 'Units & rent' }, { value: 'settings', label: 'Billing settings' }]} />
        {pay.data?.paybill && occupiedOf(p) > 0 && <Button size="sm" variant="secondary" icon={<MessageSquareText className="h-4 w-4" />} onClick={() => setTextAll(true)}>Text tenants how to pay</Button>}
      </div>
      <Confirm open={textAll} onClose={() => setTextAll(false)} onConfirm={() => sendDetails.mutate()} loading={sendDetails.isPending} confirmLabel="Send SMS"
        title={`Text ${plural(occupiedOf(p), 'tenant', 'tenants')} how to pay?`} text="Each one gets an SMS with the paybill, their own account number, the rent and the day it is due. Anyone texted in the last day is left out." />
      {tab === 'board' && <RentBoard propertyId={p.id} />}
      {tab === 'units' && <UnitsTab property={p} />}
      {tab === 'settings' && <SettingsTab property={p} />}
    </div>
  )
}

function UnitsTab({ property }: { property: Property }) {
  const qc = useQueryClient()
  const refresh = () => { qc.invalidateQueries({ queryKey: ['property', property.id] }); for (const k of ['properties', 'board', 'overview', 'tenants', 'statement', 'tenant-months']) qc.invalidateQueries({ queryKey: [k] }) }
  const tiers = [...(property.unit_type_groups ?? [])].sort((a, b) => a.sort_order - b.sort_order)
  const units = property.units ?? []
  const [editRent, setEditRent] = useState<RentTier | null>(null)
  const [rent, setRent] = useState('')
  const [addTo, setAddTo] = useState<RentTier | 'new' | null>(null)
  const [form, setForm] = useState({ name: '', rent: '', count: '', prefix: '', start: '1' })
  const [del, setDel] = useState<Unit | null>(null)

  const saveRent = useMutation({
    mutationFn: () => api.patch(`/api/rent-groups/${editRent!.id}`, { rent_amount: Number(rent) }),
    onSuccess: () => { toast.success('Rent updated — applies to this month and onward'); setEditRent(null); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const addUnits = useMutation({
    mutationFn: () => addTo === 'new'
      ? post(`/api/properties/${property.id}/rent-groups`, { name: form.name.trim(), rent_amount: Number(form.rent), unit_count: Number(form.count), unit_prefix: form.prefix.trim(), starting_number: Number(form.start) || 1, sort_order: tiers.length })
      : post(`/api/rent-groups/${(addTo as RentTier).id}/units`, { count: Number(form.count), prefix: form.prefix.trim(), starting_number: Number(form.start) || 1 }),
    onSuccess: () => { toast.success('Units added'); setAddTo(null); refresh() },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const removeUnit = useMutation({
    mutationFn: () => api.delete(`/api/units/${del!.id}`),
    onSuccess: () => { toast.success('Unit removed'); setDel(null); refresh() },
    onError: (e) => { toast.error(errorMessage(e)); setDel(null) },
  })

  const sortUnits = (list: Unit[]) => [...list].sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true }))
  const openAdd = (t: RentTier | 'new') => {
    const existing = t === 'new' ? [] : units.filter((u) => u.unit_type_group_id === t.id)
    const last = sortUnits(existing).at(-1)?.unit_number ?? ''
    const m = last.match(/^(.*?)(\d+)$/)
    setForm({ name: '', rent: '', count: '', prefix: m ? m[1] : '', start: m ? String(Number(m[2]) + 1) : '1' })
    setAddTo(t)
  }

  return (
    <div className="space-y-4">
      {tiers.map((t) => {
        const list = sortUnits(units.filter((u) => u.unit_type_group_id === t.id))
        return (
          <Card key={t.id} title={<span>{t.name} <span className="font-normal text-ink-500">· {plural(list.length, 'unit', 'units')}</span></span>}
            action={<div className="flex items-center gap-2"><span className="num text-[14px] font-bold">{kes(t.rent_amount)}</span>
              <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { setEditRent(t); setRent(String(t.rent_amount)) }}>Rent</Button></div>}>
            <div className="flex flex-wrap gap-2">
              {list.map((u) => (
                <span key={u.id} className={cls('group inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[13px] font-semibold', u.status === 'occupied' ? 'border-ink-900 bg-ink-900 text-white' : 'border-ink-300 bg-white text-ink-700')}>
                  {u.unit_number}
                  {u.status === 'vacant' && <button onClick={() => setDel(u)} className="text-ink-400 hover:text-bad-600" aria-label={`Remove ${u.unit_number}`}><Trash2 className="h-3 w-3" /></button>}
                </span>
              ))}
              <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openAdd(t)}>Add units</Button>
            </div>
          </Card>
        )
      })}
      {units.some((u) => !u.unit_type_group_id) && (
        <Card title="Other units">
          <div className="flex flex-wrap gap-2">{sortUnits(units.filter((u) => !u.unit_type_group_id)).map((u) => <span key={u.id} className="rounded-lg border border-ink-300 px-2.5 py-1.5 text-[13px] font-semibold">{u.unit_number}</span>)}</div>
          <p className="mt-2 text-[12.5px] text-ink-500">Billed at the property default rent ({kes(property.default_rent)}).</p>
        </Card>
      )}
      <Button variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => openAdd('new')}>Add a unit type</Button>

      <Modal open={!!editRent} onClose={() => setEditRent(null)} title={`Rent for ${editRent?.name ?? ''}`} subtitle="Applies to every unit of this type from the current month."
        footer={<><Button variant="secondary" onClick={() => setEditRent(null)}>Cancel</Button><Button loading={saveRent.isPending} onClick={() => saveRent.mutate()}>Save rent</Button></>}>
        <Field label="Monthly rent"><MoneyInput value={rent} onChange={setRent} autoFocus /></Field>
      </Modal>
      <Modal open={!!addTo} onClose={() => setAddTo(null)} title={addTo === 'new' ? 'Add a unit type' : `Add ${(addTo as RentTier | null)?.name ?? ''} units`}
        footer={<><Button variant="secondary" onClick={() => setAddTo(null)}>Cancel</Button><Button loading={addUnits.isPending} onClick={() => addUnits.mutate()}>Add units</Button></>}>
        <div className="space-y-4">
          {addTo === 'new' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Unit type"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. 2 Bedroom" /></Field>
              <Field label="Monthly rent"><MoneyInput value={form.rent} onChange={(v) => setForm({ ...form, rent: v })} /></Field>
            </div>
          )}
          <div className="grid grid-cols-3 gap-3">
            <Field label="How many"><Input inputMode="numeric" value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
            <Field label="Prefix"><Input value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 6) })} /></Field>
            <Field label="Start at"><Input inputMode="numeric" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></Field>
          </div>
          {Number(form.count) > 0 && <p className="text-[13px] text-ink-500">Creates {form.prefix}{Number(form.start) || 1} to {form.prefix}{(Number(form.start) || 1) + Number(form.count) - 1}</p>}
        </div>
      </Modal>
      <Confirm open={!!del} onClose={() => setDel(null)} onConfirm={() => removeUnit.mutate()} loading={removeUnit.isPending} danger confirmLabel="Remove unit"
        title={`Remove ${del?.unit_number}?`} text="The unit is removed from this property. Units with payment history can't be removed." />
    </div>
  )
}

function SettingsTab({ property }: { property: Property }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const owners = useOwners()
  const [name, setName] = useState(property.name)
  const [location, setLocation] = useState(property.location)
  const [ownerId, setOwnerId] = useState(property.owner?.id ?? '')
  const [billing, setBilling] = useState<BillingValues>({
    rent_due_day: String(property.rent_due_day ?? 5), late_fee: property.late_fee ? String(property.late_fee) : '', service_charge: property.service_charge ? String(property.service_charge) : '',
    water_billing: property.water_billing ?? 'none', water_rate: property.water_rate ? String(property.water_rate) : '',
    electricity_billing: property.electricity_billing ?? 'none', electricity_rate: property.electricity_rate ? String(property.electricity_rate) : '',
  })
  const [confirmDelete, setConfirmDelete] = useState(false)
  const save = useMutation({
    mutationFn: () => api.patch(`/api/properties/${property.id}`, { name: name.trim(), location: location.trim(), owner_id: ownerId, ...billingBody(billing) }),
    onSuccess: () => { for (const k of ['overview', 'tenants', 'statement', 'tenant-months', 'readings']) qc.invalidateQueries({ queryKey: [k] }); toast.success('Settings saved. This month’s bills use them too.'); qc.invalidateQueries({ queryKey: ['property', property.id] }); qc.invalidateQueries({ queryKey: ['properties'] }); qc.invalidateQueries({ queryKey: ['board'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/properties/${property.id}`),
    onSuccess: () => { toast.success('Property removed'); qc.invalidateQueries({ queryKey: ['properties'] }); nav('/properties') },
    onError: (e) => { toast.error(errorMessage(e)); setConfirmDelete(false) },
  })
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <Card title="Property">
        <div className="space-y-4">
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Location"><Input value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
          <Field label="Owner">
            <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>{owners.data?.map((o) => <option key={o.id} value={o.id}>{o.full_name}</option>)}</Select>
          </Field>
          <div className="border-t border-ink-100 pt-4"><Button variant="ghost" className="text-bad-700" icon={<Trash2 className="h-4 w-4" />} onClick={() => setConfirmDelete(true)}>Remove property</Button></div>
        </div>
      </Card>
      <Card title="Billing">
        <BillingFields v={billing} set={(k, val) => setBilling((b) => ({ ...b, [k]: val }))} />
        <div className="mt-4 flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate()}>Save settings</Button></div>
      </Card>
      <Confirm open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={() => remove.mutate()} loading={remove.isPending} danger confirmLabel="Remove"
        title={`Remove ${property.name}?`} text="Only possible when every unit is vacant. Payment history is kept." />
    </div>
  )
}

// ── Rent board page (choose a property) ───────────────────────────────────

export function RentPage() {
  const properties = useProperties()
  const [params, setParams] = useSearchParams()
  const list = useMemo(() => [...(properties.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [properties.data])
  const selected = params.get('property') ?? list[0]?.id ?? ''
  if (properties.isLoading) return <Loading />
  return (
    <div>
      <PageHeader title="Rent board" subtitle="Who has paid, who owes, and each unit's M-Pesa account."
        actions={list.length > 1 ? (
          <Select value={selected} onChange={(e) => setParams({ property: e.target.value })} className="sm:w-64">
            {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        ) : undefined} />
      {list.length === 0 ? (
        <div className="card"><Empty icon={<Building2 className="h-5 w-5" />} title="No properties yet" text="Add a property to see its rent board." action={<Link to="/properties?add=1"><Button>Add property</Button></Link>} /></div>
      ) : <RentBoard key={selected} propertyId={selected} />}
    </div>
  )
}
