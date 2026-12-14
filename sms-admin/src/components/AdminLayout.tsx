import { useEffect, useState, type ComponentType } from 'react'
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, LayoutDashboard, LogOut, Menu, Receipt, Send, ShieldCheck, Smartphone, Users, X } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { api, get } from '../lib/api'
import { cls } from '../lib/format'
import { Brand } from './Brand'
import { InstallButton } from './InstallButton'

type Item = { to: string; label: string; icon: ComponentType<{ className?: string }>; badge?: number }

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
  const items: Item[] = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/mpesa', label: 'M-Pesa payments', icon: Smartphone },
    { to: '/payouts', label: 'Payouts to agents', icon: Send, badge: counts?.attention },
    { to: '/unmatched', label: 'Unmatched payments', icon: AlertTriangle, badge: counts?.unmatched },
    { to: '/agents', label: 'Agents', icon: Users },
    { to: '/payments', label: 'All payments', icon: Receipt },
  ]
  if (user?.role === 'super_admin') items.push({ to: '/admins', label: 'Admins', icon: ShieldCheck })
  const signOut = async () => {
    try { await api.post('/api/auth/logout') } catch { /* ignore */ }
    clear(); qc.clear(); nav('/login')
  }
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pb-2 pt-5"><Brand dark /></div>
      <nav className="scroll-dark mt-4 flex-1 space-y-0.5 overflow-y-auto px-3">
        {items.map((i) => {
          const active = i.to === '/' ? pathname === '/' : pathname.startsWith(i.to)
          const Icon = i.icon
          return (
            <NavLink key={i.to} to={i.to} onClick={onNavigate}
              className={cls('flex items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] font-medium transition',
                active ? 'bg-white text-ink-900 shadow-btn' : 'text-ink-300 hover:bg-white/[0.06] hover:text-white')}>
              <Icon className={cls('h-[18px] w-[18px]', active ? 'text-ink-900' : 'text-ink-400')} />
              <span className="flex-1">{i.label}</span>
              {!!i.badge && <span className="rounded-full bg-bad-600 px-1.5 text-[11px] font-bold text-white">{i.badge}</span>}
            </NavLink>
          )
        })}
      </nav>
      <div className="space-y-3 border-t border-white/[0.08] p-3">
        <InstallButton />
        <div className="flex items-center gap-3 px-2 py-1.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gold-600 text-[13px] font-bold text-white">{user?.firstName?.[0]}{user?.lastName?.[0]}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold text-white">{user?.firstName} {user?.lastName}</div>
            <div className="truncate text-[12px] text-ink-400">{user?.role === 'super_admin' ? 'Super admin' : 'Admin'}</div>
          </div>
          <button onClick={signOut} className="rounded-lg p-2 text-ink-400 hover:bg-white/[0.06] hover:text-white" aria-label="Sign out"><LogOut className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  )
}

export function AdminLayout() {
  const token = useAuth((s) => s.token)
  const [drawer, setDrawer] = useState(false)
  const { pathname } = useLocation()
  useEffect(() => { setDrawer(false); window.scrollTo(0, 0) }, [pathname])
  if (!token) return <Navigate to="/login" replace />
  return (
    <div className="min-h-dvh">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[256px] bg-ink-900 lg:block"><SidebarContent /></aside>
      <header className="pt-safe sticky top-0 z-30 border-b border-ink-200 bg-white/95 backdrop-blur lg:hidden">
        <div className="flex h-14 items-center justify-between px-4">
          <Brand compact />
          <span className="text-[13px] font-extrabold tracking-[0.14em]">NEXGEN ADMIN</span>
          <button onClick={() => setDrawer(true)} className="-mr-2 rounded-xl p-2 hover:bg-ink-100" aria-label="Open menu"><Menu className="h-6 w-6" /></button>
        </div>
      </header>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/50" onClick={() => setDrawer(false)} />
          <div className="pt-safe absolute inset-y-0 right-0 w-[86%] max-w-[320px] bg-ink-900 shadow-pop">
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
