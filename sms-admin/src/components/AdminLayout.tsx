import { useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Menu, X } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { api, get } from '../lib/api'
import { cls } from '../lib/format'
import { Brand } from './Brand'
import { InstallButton } from './InstallButton'

type Item = { to: string; label: string; badge?: number }
type Group = { name: string; items: Item[] }

const CLOSED_KEY = 'admin_nav_closed'
function readClosed(): string[] {
  try { return JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') } catch { return [] }
}

function useCounts() {
  return useQuery({
    queryKey: ['admin-summary'],
    queryFn: () => get<{ payouts: { attention: number; unmatched: number } }>('/api/admin/summary'),
    refetchInterval: 60_000,
  })
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { user, clear } = useAuth()
  const qc = useQueryClient()
  const nav = useNavigate()
  const { pathname } = useLocation()
  const counts = useCounts().data?.payouts
  const [closed, setClosed] = useState<string[]>(readClosed)
  const toggle = (name: string) => setClosed((c) => {
    const next = c.includes(name) ? c.filter((n) => n !== name) : [...c, name]
    localStorage.setItem(CLOSED_KEY, JSON.stringify(next))
    return next
  })
  // In order of how often they are needed
  const groups: Group[] = [
    { name: 'Money', items: [
      { to: '/money', label: 'Money overview' },
      { to: '/payouts', label: 'Payouts to agents', badge: counts?.attention },
      { to: '/settlements', label: 'Settlements' },
      { to: '/charges', label: 'Safaricom charges' },
      { to: '/payments', label: 'All payments' },
      { to: '/statement', label: 'Statement check' },
    ] },
    { name: 'Paybill', items: [
      { to: '/unmatched', label: 'Unmatched payments', badge: counts?.unmatched },
      { to: '/other-payments', label: 'Other businesses' },
      { to: '/mpesa', label: 'M-Pesa setup' },
    ] },
    { name: 'People', items: [
      { to: '/agents', label: 'Agents' },
      ...(user?.role === 'super_admin' ? [{ to: '/admins', label: 'Admins' }] : []),
    ] },
    { name: 'Settings', items: [
      { to: '/messaging', label: 'Email & SMS' },
      { to: '/account', label: 'My account' },
    ] },
  ]
  const link = (i: Item) => {
    const active = i.to === '/' ? pathname === '/' : pathname.startsWith(i.to)
    return (
      <NavLink key={i.to} to={i.to} onClick={onNavigate}
        className={cls('flex items-center gap-3 border-l-4 py-[9px] pl-4 pr-4 text-[15px] font-semibold', active ? 'border-gold-300 bg-ink-800 text-white' : 'border-transparent text-ink-300 hover:bg-ink-800 hover:text-white')}>
        <span className="flex-1">{i.label}</span>
        {!!i.badge && <span className="rounded bg-bad-600 px-1.5 text-[11px] font-bold text-white">{i.badge}</span>}
      </NavLink>
    )
  }
  const signOut = async () => {
    try { await api.post('/api/auth/logout') } catch { /* ignore */ }
    clear(); qc.clear(); nav('/login')
  }
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pb-2 pt-5"><Brand dark /></div>
      <nav className="scroll-dark mt-4 flex-1 overflow-y-auto pb-4">
        {link({ to: '/', label: 'Dashboard' })}
        {groups.map((g) => {
          const holdsActive = g.items.some((i) => pathname.startsWith(i.to))
          const open = holdsActive || !closed.includes(g.name)
          const badges = g.items.reduce((n, i) => n + (i.badge ?? 0), 0)
          return (
            <div key={g.name} className="mt-3">
              <button onClick={() => toggle(g.name)} aria-expanded={open}
                className="flex w-full items-center gap-2 pb-1.5 pl-5 pr-4 pt-2 text-[13px] font-semibold text-ink-400 hover:text-white">
                <span className="flex-1 text-left">{g.name}</span>
                {!open && badges > 0 && <span className="rounded bg-bad-600 px-1.5 text-[10.5px] font-bold normal-case tracking-normal text-white">{badges}</span>}
                <ChevronDown className={cls('h-3.5 w-3.5 transition', !open && '-rotate-90')} />
              </button>
              {open && <div className="">{g.items.map(link)}</div>}
            </div>
          )
        })}
      </nav>
      <div className="space-y-3 border-t border-ink-700 p-3">
        <InstallButton />
        <div className="flex items-center gap-1 px-1 py-1">
          <NavLink to="/account" onClick={onNavigate} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-0.5 hover:bg-ink-800" title="My account">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-gold-300 text-[13.5px] font-extrabold text-ink-950">{user?.firstName?.[0]}{user?.lastName?.[0]}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold text-white">{user?.firstName} {user?.lastName}</div>
            <div className="truncate text-[12px] text-ink-400">{user?.role === 'super_admin' ? 'Super admin' : 'Admin'} · My account</div>
          </div>
          </NavLink>
          <button onClick={signOut} className="shrink-0 rounded-md px-2.5 py-2 text-[13.5px] font-semibold text-ink-300 hover:bg-ink-800 hover:text-white">Sign out</button>
        </div>
      </div>
    </div>
  )
}

export function AdminLayout() {
  const token = useAuth((s) => s.token)
  const mustChange = useAuth((s) => !!s.user?.mustChangePassword)
  const [drawer, setDrawer] = useState(false)
  const { pathname } = useLocation()
  useEffect(() => { setDrawer(false); window.scrollTo(0, 0) }, [pathname])
  if (!token) return <Navigate to="/login" replace />
  // A temporary password must be replaced before anything else
  if (mustChange && pathname !== '/account') return <Navigate to="/account" replace />
  return (
    <div className="min-h-dvh">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[256px] bg-ink-900 lg:block"><SidebarContent /></aside>
      <header className="pt-safe sticky top-0 z-30 border-b border-ink-200 bg-white lg:hidden">
        <div className="flex h-14 items-center justify-between px-4">
          <Brand compact />
          <span className="text-[16px] font-extrabold tracking-[-.01em]">FPESA Admin</span>
          <button onClick={() => setDrawer(true)} className="-mr-2 rounded-lg p-2 hover:bg-ink-100" aria-label="Open menu"><Menu className="h-6 w-6" /></button>
        </div>
      </header>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/50" onClick={() => setDrawer(false)} />
          <div className="pt-safe absolute inset-y-0 right-0 w-[86%] max-w-[320px] bg-ink-900">
            <button onClick={() => setDrawer(false)} className="absolute right-3 top-4 z-10 rounded-lg p-2 text-ink-300" aria-label="Close menu"><X className="h-5 w-5" /></button>
            <SidebarContent onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}
      <main className="lg:pl-[256px]">
        <div className="mx-auto w-full max-w-[1180px] px-4 pb-16 pt-5 sm:px-6 lg:px-10 lg:pt-9"><Outlet /></div>
      </main>
    </div>
  )
}
