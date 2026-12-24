import { useCallback, useEffect, useState, type ComponentType } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { CloudUpload } from 'lucide-react'
import { discardPayment, retryPayment, syncPayments, useOutbox } from '../lib/outbox'
import { get } from '../lib/api'
import { kes, plural, dateTime, thisMonth } from '../lib/format'
import { useProperties } from '../lib/queries'
import { Button, Confirm, Modal } from './ui'
import {
  BarChart3, Bell, Building2, ChevronDown, CircleHelp, Droplets, FileSignature, FileText, Grid2x2, LayoutDashboard, LogOut, Menu, Receipt,
  Settings, UserRound, Users, Wallet, WifiOff, Wrench, X,
} from 'lucide-react'
import { useAuth } from '../lib/auth'
import { api } from '../lib/api'
import { cls } from '../lib/format'
import { useProfile } from '../lib/queries'
import { clearLocalData, useOnline } from '../lib/offline'
import { Brand } from './Brand'
import { InstallButton } from './InstallButton'

type Item = { to: string; label: string; icon: ComponentType<{ className?: string }> }
type Group = { label: string; items: Item[] }

const DASHBOARD: Item = { to: '/', label: 'Dashboard', icon: LayoutDashboard }
const GROUPS: Group[] = [
  { label: 'Rent & money', items: [
    { to: '/rent', label: 'Rent board', icon: Grid2x2 },
    { to: '/payments', label: 'Payments', icon: Wallet },
    { to: '/utilities', label: 'Water & electricity', icon: Droplets },
    { to: '/expenses', label: 'Expenses', icon: Wrench },
  ] },
  { label: 'Portfolio', items: [
    { to: '/properties', label: 'Properties', icon: Building2 },
    { to: '/tenants', label: 'Tenants', icon: Users },
    { to: '/owners', label: 'Owners', icon: UserRound },
    { to: '/leases', label: 'Leases', icon: FileSignature },
  ] },
  { label: 'Communication', items: [
    { to: '/reminders', label: 'Reminders', icon: Bell },
  ] },
  { label: 'Reports', items: [
    { to: '/reports', label: 'Owner statements', icon: FileText },
    { to: '/records', label: 'Records & exports', icon: BarChart3 },
  ] },
]
const SETTINGS: Item = { to: '/settings', label: 'Settings', icon: Settings }
const HELP: Item = { to: '/help', label: 'Help', icon: CircleHelp }

const BOTTOM: Item[] = [
  DASHBOARD,
  { to: '/rent', label: 'Rent', icon: Grid2x2 },
  { to: '/tenants', label: 'Tenants', icon: Users },
  { to: '/payments', label: 'Payments', icon: Receipt },
]

function isActive(pathname: string, to: string) {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)
}

function NavItem({ item, onClick }: { item: Item; onClick?: () => void }) {
  const { pathname } = useLocation()
  const active = isActive(pathname, item.to)
  const Icon = item.icon
  return (
    <NavLink to={item.to} onClick={onClick}
      className={cls('group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] font-medium transition',
        active ? 'bg-white text-ink-900 shadow-btn' : 'text-ink-300 hover:bg-white/[0.06] hover:text-white')}>
      <Icon className={cls('h-[18px] w-[18px]', active ? 'text-ink-900' : 'text-ink-400 group-hover:text-white')} />
      {item.label}
    </NavLink>
  )
}

function NavGroup({ group, onNavigate }: { group: Group; onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const hasActive = group.items.some((i) => isActive(pathname, i.to))
  const [open, setOpen] = useState(true)
  useEffect(() => { if (hasActive) setOpen(true) }, [hasActive])
  return (
    <div>
      <button onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-3 pb-1.5 pt-4 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-500 hover:text-ink-300">
        {group.label}
        <ChevronDown className={cls('h-3.5 w-3.5 transition', !open && '-rotate-90')} />
      </button>
      {open && <div className="space-y-0.5">{group.items.map((i) => <NavItem key={i.to} item={i} onClick={onNavigate} />)}</div>}
    </div>
  )
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { user, clear } = useAuth()
  const qc = useQueryClient()
  const nav = useNavigate()
  const profile = useProfile()
  const pending = useOutbox(user?.id).length
  const [askSignOut, setAskSignOut] = useState(false)
  const signOut = async () => {
    try { await api.post('/api/auth/logout') } catch { /* ignore */ }
    clear()
    qc.clear()
    await clearLocalData()
    nav('/login')
  }
  const business = profile.data?.agent.business_name
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pb-2 pt-5"><Brand dark /></div>
      <nav className="scroll-dark mt-3 flex-1 overflow-y-auto px-3 pb-4">
        <NavItem item={DASHBOARD} onClick={onNavigate} />
        {GROUPS.map((g) => <NavGroup key={g.label} group={g} onNavigate={onNavigate} />)}
        <div className="mt-4 space-y-0.5 border-t border-white/[0.08] pt-4"><NavItem item={SETTINGS} onClick={onNavigate} /><NavItem item={HELP} onClick={onNavigate} /></div>
      </nav>
      <div className="space-y-3 border-t border-white/[0.08] p-3">
        <InstallButton />
        <div className="flex items-center gap-1 rounded-xl px-1 py-1">
          <Link to="/settings#account" onClick={onNavigate} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-0.5 hover:bg-white/[0.06]" title="Your profile, email and password">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gold-600 text-[13px] font-bold text-white">
              {(user?.firstName?.[0] ?? '') + (user?.lastName?.[0] ?? '')}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-white">{user?.firstName} {user?.lastName}</div>
              <div className="truncate text-[12px] text-ink-400">{business ?? user?.email} · Profile</div>
            </div>
          </Link>
          <button onClick={() => (pending ? setAskSignOut(true) : void signOut())} className="rounded-lg p-2 text-ink-400 hover:bg-white/[0.06] hover:text-white" title="Sign out" aria-label="Sign out">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
      <Confirm open={askSignOut} onClose={() => setAskSignOut(false)} onConfirm={() => { setAskSignOut(false); void signOut() }} confirmLabel="Sign out"
        title="Payments not synced yet"
        text={<>{plural(pending, 'payment', 'payments')} recorded offline {pending === 1 ? 'is' : 'are'} still on this device. {pending === 1 ? 'It stays' : 'They stay'} safe and will sync the next time you sign in here — but not from another device.</>} />
    </div>
  )
}

/** Shown while the internet is down: saved data stays readable, saving waits. */
/**
 * Sends payments recorded offline as soon as the connection is back, and
 * keeps each property's rent board saved on this device, so payments can be
 * recorded against the right tenant without internet.
 */
function useOfflineSync() {
  const qc = useQueryClient()
  const user = useAuth((s) => s.user)
  const online = useOnline()
  const outbox = useOutbox(user?.id)
  const waiting = outbox.filter((p) => p.status === 'waiting').length
  const properties = useProperties()

  const sync = useCallback(async (manual = false) => {
    if (!user) return
    const n = await syncPayments(user.id)
    if (n > 0) {
      toast.success(`${plural(n, 'payment', 'payments')} recorded offline ${n === 1 ? 'is' : 'are'} now saved`)
      for (const k of ['overview', 'payments', 'board', 'tenants', 'tenant', 'tenant-months', 'statement', 'payment-summary']) qc.invalidateQueries({ queryKey: [k] })
    } else if (manual && !navigator.onLine) toast.error('Still offline — they will sync when the internet is back')
  }, [user, qc])

  // On start, when the connection returns, and every 30 s while some wait
  useEffect(() => { if (online && waiting) void sync() }, [online, waiting, sync])
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => { if (navigator.onLine) void sync() }, 30_000)
    return () => clearInterval(t)
  }, [waiting, sync])

  // Keep every property's rent board on this device (first 40 properties)
  useEffect(() => {
    if (!online || !properties.data) return
    const month = thisMonth()
    for (const p of properties.data.slice(0, 40)) {
      void qc.prefetchQuery({ queryKey: ['board', p.id, month], queryFn: () => get(`/api/billing/board/${p.id}`, { month }), staleTime: 5 * 60_000 })
    }
  }, [online, properties.data, qc])

  return { outbox, sync }
}

/** "3 payments waiting to sync" — with the list, retry and discard. */
function OutboxBar() {
  const { outbox, sync } = useOfflineSync()
  const [open, setOpen] = useState(false)
  const [discard, setDiscard] = useState<string | null>(null)
  if (!outbox.length) return null
  const failed = outbox.filter((p) => p.status === 'failed').length
  const total = outbox.reduce((s, p) => s + p.body.gross_amount, 0)
  return (
    <>
      <button onClick={() => setOpen(true)}
        className={cls('no-print flex w-full items-center justify-center gap-2 px-4 py-2 text-center text-[13px] font-semibold',
          failed ? 'bg-bad-50 text-bad-700' : 'bg-gold-50 text-ink-900')}>
        <CloudUpload className="h-4 w-4 shrink-0" />
        {failed
          ? `${plural(failed, 'payment', 'payments')} recorded offline could not be saved — tap to fix`
          : `${plural(outbox.length, 'payment', 'payments')} (${kes(total)}) saved on this device, waiting to sync — tap to see`}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} size="lg" title="Payments waiting to sync"
        subtitle="Recorded without internet. They are sent automatically when the connection is back."
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Close</Button><Button icon={<CloudUpload className="h-4 w-4" />} onClick={() => void sync(true)}>Sync now</Button></>}>
        <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
          {outbox.map((p) => (
            <li key={p.id} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="font-semibold">{p.label.tenant || 'Tenant'} · {p.label.unit}</div>
                <div className="text-[12.5px] text-ink-500">{p.label.property} · {p.body.payment_method === 'cash' ? 'Cash' : p.body.payment_method === 'bank' ? 'Bank' : 'M-Pesa'} · received {dateTime(p.receivedAt)}</div>
                {p.status === 'failed' && <div className="mt-0.5 text-[12.5px] font-medium text-bad-700">{p.error}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="num font-bold">{kes(p.body.gross_amount)}</span>
                {p.status === 'syncing' ? <span className="chip bg-ink-100 text-ink-600">Sending…</span>
                  : p.status === 'failed' ? <>
                    <Button size="sm" variant="secondary" onClick={() => void retryPayment(p.id).then(() => sync(true))}>Try again</Button>
                    <Button size="sm" variant="ghost" onClick={() => setDiscard(p.id)}>Discard</Button>
                  </> : <span className="chip bg-gold-50 text-ink-800">Waiting</span>}
              </div>
            </li>
          ))}
        </ul>
      </Modal>
      <Confirm open={!!discard} onClose={() => setDiscard(null)} danger confirmLabel="Discard"
        onConfirm={() => { if (discard) void discardPayment(discard); setDiscard(null) }}
        title="Discard this payment?" text="It is removed from this device and will not be saved. Record it again if the money was received." />
    </>
  )
}

function OfflineNotice() {
  const online = useOnline()
  if (online) return null
  return (
    <div className="no-print flex items-center justify-center gap-2 bg-ink-900 px-4 py-2 text-center text-[13px] font-medium text-white">
      <WifiOff className="h-4 w-4 shrink-0 text-gold-400" />
      You are offline. Showing the records saved on this device. Payments you record are kept here and sync when you are back online.
    </div>
  )
}

export function AppLayout() {
  const token = useAuth((s) => s.token)
  const mustChange = useAuth((s) => !!s.user?.mustChangePassword)
  const [drawer, setDrawer] = useState(false)
  const { pathname } = useLocation()
  useEffect(() => { setDrawer(false); window.scrollTo(0, 0) }, [pathname])
  if (!token) return <Navigate to="/login" replace />
  // A password the administrator set must be replaced first
  if (mustChange && pathname !== '/settings') return <Navigate to="/settings#password" replace />

  return (
    <div className="min-h-dvh">
      {/* Laptop: fixed dark sidebar */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-[264px] bg-ink-900 lg:block">
        <SidebarContent />
      </aside>

      {/* Phone/tablet: top bar */}
      <header className="no-print pt-safe sticky top-0 z-30 border-b border-ink-200 bg-white/95 backdrop-blur lg:hidden">
        <div className="flex h-14 items-center justify-between px-4">
          <Link to="/"><Brand compact /></Link>
          <span className="absolute left-1/2 -translate-x-1/2 text-[13px] font-extrabold tracking-[0.14em] text-ink-900">FPESA MARKETSYNC</span>
          <button onClick={() => setDrawer(true)} className="-mr-2 rounded-xl p-2 text-ink-800 hover:bg-ink-100" aria-label="Open menu">
            <Menu className="h-6 w-6" />
          </button>
        </div>
      </header>

      {/* Phone/tablet: drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/50" onClick={() => setDrawer(false)} />
          <div className="pt-safe absolute inset-y-0 right-0 w-[86%] max-w-[320px] bg-ink-900 shadow-pop">
            <button onClick={() => setDrawer(false)} className="absolute right-3 top-4 z-10 rounded-lg p-2 text-ink-300 hover:text-white" aria-label="Close menu">
              <X className="h-5 w-5" />
            </button>
            <SidebarContent onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      <main className="lg:pl-[264px] print:pl-0">
        {/* one sticky strip, so the two notices stack instead of overlapping */}
        <div className="no-print sticky top-14 z-20 lg:top-0">
          <OfflineNotice />
          <OutboxBar />
        </div>
        <div className="mx-auto w-full max-w-[1240px] px-4 pb-28 pt-5 sm:px-6 lg:px-10 lg:pb-12 lg:pt-9">
          <Outlet />
        </div>
      </main>

      {/* Phone: bottom tabs */}
      <nav className="no-print pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white/95 backdrop-blur lg:hidden">
        <div className="grid grid-cols-5">
          {BOTTOM.map((i) => {
            const active = isActive(pathname, i.to)
            const Icon = i.icon
            return (
              <NavLink key={i.to} to={i.to} className={cls('flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-semibold', active ? 'text-ink-900' : 'text-ink-400')}>
                <Icon className="h-[22px] w-[22px]" />
                {i.label}
              </NavLink>
            )
          })}
          <button onClick={() => setDrawer(true)} className="flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-semibold text-ink-400">
            <Menu className="h-[22px] w-[22px]" />
            More
          </button>
        </div>
      </nav>
    </div>
  )
}
