import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Bell, ChevronLeft, Copy, KeyRound, MessageCircle, ChevronRight, Download, FileSignature, FileText, Upload, LogOut, Mail, Pencil, Phone, Plus, UserRound, Users } from 'lucide-react'
import { errorMessage, getPaged, post } from '../lib/api'
import type { Owner, Tenant } from '../lib/types'
import { useOwners, useProperties } from '../lib/queries'
import { cls, date, downloadCsv, kes, prettyPhone } from '../lib/format'
import { Badge, Button, Empty, ErrorBox, Loading, Modal, PageHeader, SearchInput, Select, Tabs } from '../components/ui'
import { MoveOutModal, OwnerModal, StatementModal, TenantModal } from '../components/forms'
import { ImportTenantsModal } from '../components/importTenants'

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

// ── Tenants ───────────────────────────────────────────────────────────────

export function TenantsPage() {
  const [params, setParams] = useSearchParams()
  const properties = useProperties()
  const [status, setStatus] = useState<'active' | 'former' | 'all'>('active')
  const [propertyId, setPropertyId] = useState('')
  const [sort, setSort] = useState<'recent' | 'earliest' | 'name'>('recent')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const q = useDebounced(search)
  useEffect(() => setPage(1), [status, propertyId, sort, q])

  const list = useQuery({
    queryKey: ['tenants', status, propertyId, sort, q, page],
    queryFn: () => getPaged<Tenant>('/api/tenants', { status, propertyId: propertyId || undefined, sort, search: q || undefined, page, pageSize: 50 }),
    placeholderData: keepPreviousData,
  })
  const [edit, setEdit] = useState<Tenant | null>(null)
  const [moveOut, setMoveOut] = useState<Tenant | null>(null)
  const [statement, setStatement] = useState<string | null>(null)
  const adding = params.get('add') === '1'
  const [importing, setImporting] = useState(false)

  const remind = useMutation({
    mutationFn: (t: Tenant) => post('/api/reminders/send', { tenantId: t.id, channel: 'sms' }),
    onSuccess: () => toast.success('Reminder sent by SMS'),
    onError: (e) => toast.error(errorMessage(e)),
  })

  const rows = list.data?.rows ?? []
  const total = list.data?.meta.total ?? 0
  const pages = Math.max(1, Math.ceil(total / 50))

  const exportCsv = () => downloadCsv(`tenants-${status}.csv`, [
    ['Name', 'Phone', 'Email', 'Property', 'Unit', 'Moved in', 'Lease ends', 'Deposit', 'Balance', 'Status'],
    ...rows.map((t) => [t.full_name, t.phone, t.email, t.unit?.property?.name, t.unit?.unit_number, t.lease_start, t.lease_end, t.deposit_amount, t.balance, t.is_active ? 'Active' : 'Moved out']),
  ])

  return (
    <div>
      <PageHeader title="Tenants" subtitle={list.data ? `${total} ${status === 'former' ? 'former' : status === 'all' ? '' : 'current'} tenant${total === 1 ? '' : 's'}` : ' '}
        actions={<>
          <Button variant="secondary" icon={<Upload className="h-4 w-4" />} onClick={() => setImporting(true)}>Import</Button>
          <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!rows.length}>Export</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setParams({ add: '1' })}>Add tenant</Button>
        </>} />

      <div className="mb-4 space-y-2.5">
        <Tabs value={status} onChange={setStatus} items={[{ value: 'active', label: 'Current' }, { value: 'former', label: 'Moved out' }, { value: 'all', label: 'All' }]} />
        <div className="grid gap-2.5 sm:grid-cols-[1fr_220px_200px]">
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone or unit" />
          <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
            <option value="">All properties</option>
            {properties.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="recent">Latest move-in first</option>
            <option value="earliest">Earliest move-in first</option>
            <option value="name">Name A–Z</option>
          </Select>
        </div>
      </div>

      {list.isLoading ? <Loading /> : (list.isError && !list.data) ? <ErrorBox message="Could not load tenants." onRetry={() => list.refetch()} /> : rows.length === 0 ? (
        <div className="card"><Empty icon={<Users className="h-5 w-5" />} title={search || propertyId ? 'No tenants match' : status === 'former' ? 'No former tenants' : 'No tenants yet'}
          text={!search && status === 'active' ? 'Add a tenant to a vacant unit. Rent is billed automatically each month.' : undefined}
          action={!search && status === 'active' && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setParams({ add: '1' })}>Add tenant</Button>} /></div>
      ) : (
        <>
          <div className="card hidden overflow-visible p-0 md:block">
            <table className="w-full text-[14px]">
              <thead className="border-b border-ink-200 bg-ink-50/70">
                <tr><th className="th">Tenant</th><th className="th">Unit</th><th className="th">Moved in</th><th className="th text-right">Balance</th><th className="th">Status</th><th className="th" /></tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {rows.map((t) => (
                  <tr key={t.id} className="hover:bg-ink-50/50">
                    <td className="td"><Link to={`/tenants/${t.id}`} className="font-semibold text-ink-900 hover:underline">{t.full_name}</Link><div className="text-[12.5px] text-ink-500">{prettyPhone(t.phone)}</div></td>
                    <td className="td"><div className="font-medium">{t.unit?.unit_number}</div><div className="text-[12.5px] text-ink-500">{t.unit?.property?.name}</div></td>
                    <td className="td whitespace-nowrap"><div className="font-medium">{date(t.lease_start)}</div>{!t.is_active && t.move_out_date && <div className="text-[12.5px] text-ink-500">Left {date(t.move_out_date)}</div>}</td>
                    <td className={cls('td num text-right font-semibold', (t.balance ?? 0) > 0 ? 'text-bad-700' : 'text-ink-700')}>{t.balance === null ? '—' : kes(t.balance)}</td>
                    <td className="td"><Badge status={t.is_active ? 'active' : 'former'} /></td>
                    <td className="td">
                      <div className="flex justify-end gap-1">
                        <Link to={`/tenants/${t.id}`} title="Tenant details, lease and documents" className="rounded-lg p-2 text-ink-500 transition hover:bg-ink-100 hover:text-ink-900"><FileSignature className="h-4 w-4" /></Link>
                        <IconBtn title="Statement" onClick={() => setStatement(t.id)}><FileText className="h-4 w-4" /></IconBtn>
                        {t.is_active && <>
                          <IconBtn title="Send reminder" onClick={() => remind.mutate(t)}><Bell className="h-4 w-4" /></IconBtn>
                          <IconBtn title="Edit" onClick={() => setEdit(t)}><Pencil className="h-4 w-4" /></IconBtn>
                          <IconBtn title="Move out" onClick={() => setMoveOut(t)}><LogOut className="h-4 w-4" /></IconBtn>
                        </>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2.5 md:hidden">
            {rows.map((t) => (
              <li key={t.id} className="card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link to={`/tenants/${t.id}`} className="block truncate text-[15px] font-bold text-ink-900">{t.full_name}</Link>
                    <div className="text-[13px] text-ink-600">{t.unit?.property?.name} · {t.unit?.unit_number}</div>
                    <div className="mt-0.5 text-[12.5px] text-ink-500">Moved in {date(t.lease_start)}{!t.is_active && t.move_out_date ? ` · left ${date(t.move_out_date)}` : ''}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    {t.balance !== null ? <div className={cls('num text-[15px] font-bold', (t.balance ?? 0) > 0 ? 'text-bad-700' : 'text-ok-700')}>{kes(t.balance)}</div> : <Badge status="former" />}
                    {t.balance !== null && <div className="text-[11.5px] text-ink-500">balance</div>}
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-1.5 border-t border-ink-100 pt-3">
                  <Link to={`/tenants/${t.id}`} className="flex flex-col items-center gap-1 rounded-lg py-1.5 text-[11.5px] font-semibold text-ink-700 hover:bg-ink-50"><FileSignature className="h-4 w-4" />Details</Link>
                  <a href={`tel:${t.phone}`} className="flex flex-col items-center gap-1 rounded-lg py-1.5 text-[11.5px] font-semibold text-ink-700 hover:bg-ink-50"><Phone className="h-4 w-4" />Call</a>
                  {t.is_active && <MobileAction onClick={() => setEdit(t)} icon={<Pencil className="h-4 w-4" />} label="Edit" />}
                  {t.is_active && <MobileAction onClick={() => setMoveOut(t)} icon={<LogOut className="h-4 w-4" />} label="Move out" />}
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="mt-4 flex items-center justify-between text-[13.5px] text-ink-600">
              <span>Page {page} of {pages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)} icon={<ChevronLeft className="h-4 w-4" />}>Prev</Button>
                <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next<ChevronRight className="h-4 w-4" /></Button>
              </div>
            </div>
          )}
        </>
      )}

      <TenantModal open={adding || !!edit} onClose={() => { setEdit(null); if (adding) setParams({}) }} tenant={edit} />
      <MoveOutModal open={!!moveOut} onClose={() => setMoveOut(null)} tenant={moveOut} />
      <StatementModal open={!!statement} onClose={() => setStatement(null)} tenantId={statement} />
      <ImportTenantsModal open={importing} onClose={() => setImporting(false)} />
    </div>
  )
}

function IconBtn({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return <button title={title} aria-label={title} onClick={onClick} className="rounded-lg p-2 text-ink-500 transition hover:bg-ink-100 hover:text-ink-900">{children}</button>
}
function MobileAction({ onClick, icon, label }: { onClick: () => void; icon: React.ReactNode; label: string }) {
  return <button onClick={onClick} className="flex flex-col items-center gap-1 rounded-lg py-1.5 text-[11.5px] font-semibold text-ink-700 hover:bg-ink-50">{icon}{label}</button>
}

// ── Owners ────────────────────────────────────────────────────────────────

/** The landlord's private link to their portal: sent for you, or shared by hand. */
function OwnerInvite({ owner, onClose }: { owner: Owner | null; onClose: () => void }) {
  const send = useMutation({ mutationFn: (id: string) => post<{ link: string; days: number; sent: { email: boolean; sms: boolean } }>(`/api/owners/${id}/invite`) })
  const { reset } = send
  useEffect(() => { reset() }, [owner?.id, reset])
  if (!owner) return null
  const active = owner.must_change_password === false, d = send.data, first = owner.full_name.split(' ')[0]
  const text = d ? `Hello ${first}, this is your private link to see your buildings and rent as it comes in: ${d.link}` : ''
  const went = d ? [d.sent.email && 'email', d.sent.sms && 'SMS'].filter(Boolean).join(' and ') : ''
  return (
    <Modal open onClose={onClose} title={active ? 'New portal link' : `Invite ${first} to the owner portal`} subtitle={`${owner.full_name} · ${prettyPhone(owner.phone)}`}
      footer={d ? <Button onClick={onClose}>Done</Button> : <><Button variant="secondary" onClick={onClose}>Not now</Button><Button loading={send.isPending} onClick={() => send.mutate(owner.id)}>{active ? 'Send a new link' : 'Send the invite'}</Button></>}>
      {!d ? (
        <div className="space-y-3 text-[14.5px] leading-relaxed text-ink-700">
          <p>{active ? `${first} already uses the portal. A new link lets them choose a new password.` : `${first} sees only their own buildings: rent as it comes in, who has paid, and their statements. They cannot change anything.`}</p>
          {send.isError && <div className="rounded-xl bg-bad-50 px-3.5 py-2.5 text-[13.5px] text-bad-700">{errorMessage(send.error)}</div>}
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-[14.5px] text-ink-700">{went ? `Sent by ${went}. You can also share it yourself.` : 'It could not be sent from here. Share the link yourself.'}</p>
          <div className="break-all rounded-xl border border-ink-200 bg-ink-50 px-3.5 py-3 font-mono text-[12px] leading-relaxed text-ink-700 line-clamp-3">{d.link}</div>
          <div className="grid grid-cols-2 gap-2.5">
            <Button variant="secondary" icon={<Copy className="h-4 w-4" />} onClick={() => navigator.clipboard.writeText(d.link).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'))}>Copy link</Button>
            <a href={`https://wa.me/${owner.phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><Button block variant="secondary" icon={<MessageCircle className="h-4 w-4" />}>WhatsApp</Button></a>
          </div>
          <p className="text-[12.5px] text-ink-500">Works once and expires in {d.days} days. Share it only with {first}.</p>
        </div>
      )}
    </Modal>
  )
}

export function OwnersPage() {
  const owners = useOwners()
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<'recent' | 'earliest' | 'name'>('recent')
  const [params, setParams] = useSearchParams()
  const [edit, setEditing] = useState<Owner | null | 'new'>(params.get('add') === '1' ? 'new' : null)
  const setEdit = (v: Owner | null | 'new') => { setEditing(v); if (params.get('add')) setParams({}, { replace: true }) }
  const [invite, setInvite] = useState<Owner | null>(null)
  const list = useMemo(() => {
    const s = search.trim().toLowerCase()
    const rows = (owners.data ?? []).filter((o) => !s || `${o.full_name} ${o.phone} ${o.email ?? ''}`.toLowerCase().includes(s))
    return [...rows].sort(sort === 'name' ? (a, b) => a.full_name.localeCompare(b.full_name)
      : sort === 'earliest' ? (a, b) => a.created_at.localeCompare(b.created_at) : (a, b) => b.created_at.localeCompare(a.created_at))
  }, [owners.data, search, sort])

  return (
    <div>
      <PageHeader title="Owners" subtitle="Landlords whose properties you manage."
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>Add owner</Button>} />
      <div className="mb-4 grid gap-2.5 sm:grid-cols-[1fr_200px]">
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone or email" />
        <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="recent">Newest first</option>
          <option value="earliest">Oldest first</option>
          <option value="name">Name A–Z</option>
        </Select>
      </div>
      {owners.isLoading ? <Loading /> : list.length === 0 ? (
        <div className="card"><Empty icon={<UserRound className="h-5 w-5" />} title={owners.data?.length ? 'No owners match' : 'No owners yet'} text="Add the landlord before adding their property." /></div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((o) => (
            <div key={o.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[14px] font-bold text-white">{o.full_name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</div>
                  <div className="min-w-0"><div className="truncate font-bold">{o.full_name}</div><div className="text-[12.5px] text-ink-500">Added {date(o.created_at)}</div></div>
                </div>
                <button onClick={() => setEdit(o)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-900" aria-label="Edit"><Pencil className="h-4 w-4" /></button>
              </div>
              <div className="mt-4 space-y-1.5 text-[13.5px] text-ink-700">
                <a href={`tel:${o.phone}`} className="flex items-center gap-2 hover:text-ink-900"><Phone className="h-3.5 w-3.5 text-ink-400" />{prettyPhone(o.phone)}</a>
                {o.email && <a href={`mailto:${o.email}`} className="flex items-center gap-2 truncate hover:text-ink-900"><Mail className="h-3.5 w-3.5 text-ink-400" />{o.email}</a>}
              </div>
              <div className="mt-4 border-t border-ink-100 pt-3 text-[13px] text-ink-600">
                {o.properties?.length ? o.properties.map((p) => p.name).join(', ') : 'No properties yet'}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-ink-100 pt-3">
                <span className="text-[12.5px] text-ink-500">{o.must_change_password === false ? `Portal open${o.last_login_at ? ` · last in ${date(o.last_login_at)}` : ''}` : 'Not on the portal yet'}</span>
                <Button size="sm" variant={o.must_change_password === false ? 'ghost' : 'secondary'} icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => setInvite(o)}>{o.must_change_password === false ? 'New link' : 'Invite'}</Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <OwnerModal open={!!edit} onClose={() => setEdit(null)} owner={edit === 'new' ? null : edit} onSaved={(o) => { if (edit === 'new') setInvite(o) }} />
      <OwnerInvite owner={invite} onClose={() => setInvite(null)} />
    </div>
  )
}
