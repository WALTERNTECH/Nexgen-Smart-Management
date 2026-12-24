import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { QueryCache, QueryClient } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { CACHE_BUSTER, CACHE_MAX_AGE, keepStorage, persister } from './lib/offline'
import toast, { Toaster } from 'react-hot-toast'
import { AppLayout } from './components/AppLayout'
import { Loading } from './components/ui'
import { useAuth } from './lib/auth'
import { ForgotPasswordPage, LoginPage, RegisterPage } from './pages/AuthPages'
import DashboardPage from './pages/DashboardPage'

const SCREENS = [
  () => import('./pages/PropertiesPage'), () => import('./pages/PeoplePages'), () => import('./pages/MoneyPages'), () => import('./pages/ReportPages'),
  () => import('./pages/TenantDetailPage'), () => import('./pages/LeasesPage'), () => import('./pages/SettingsPages'), () => import('./pages/GuidePage'),
]
const Properties = lazy(() => import('./pages/PropertiesPage').then((m) => ({ default: m.PropertiesPage })))
const PropertyDetail = lazy(() => import('./pages/PropertiesPage').then((m) => ({ default: m.PropertyDetailPage })))
const Rent = lazy(() => import('./pages/PropertiesPage').then((m) => ({ default: m.RentPage })))
const Tenants = lazy(() => import('./pages/PeoplePages').then((m) => ({ default: m.TenantsPage })))
const Owners = lazy(() => import('./pages/PeoplePages').then((m) => ({ default: m.OwnersPage })))
const Payments = lazy(() => import('./pages/MoneyPages').then((m) => ({ default: m.PaymentsPage })))
const Utilities = lazy(() => import('./pages/MoneyPages').then((m) => ({ default: m.UtilitiesPage })))
const Expenses = lazy(() => import('./pages/MoneyPages').then((m) => ({ default: m.ExpensesPage })))
const Reports = lazy(() => import('./pages/ReportPages').then((m) => ({ default: m.ReportsPage })))
const Records = lazy(() => import('./pages/ReportPages').then((m) => ({ default: m.RecordsPage })))
const TenantDetail = lazy(() => import('./pages/TenantDetailPage').then((m) => ({ default: m.TenantDetailPage })))
const Leases = lazy(() => import('./pages/LeasesPage').then((m) => ({ default: m.LeasesPage })))
const Reminders = lazy(() => import('./pages/SettingsPages').then((m) => ({ default: m.RemindersPage })))
const Settings = lazy(() => import('./pages/SettingsPages').then((m) => ({ default: m.SettingsPage })))

const Guide = lazy(() => import('./pages/GuidePage').then((m) => ({ default: m.GuidePage })))

const Landing = lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })))
const Privacy = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.PrivacyPage })))
const Owner = lazy(() => import('./pages/OwnerPortal').then((m) => ({ default: m.OwnerPortal })))
const Terms = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.TermsPage })))

/** Visitors get the website at the front door; agents, and anyone who installed
 *  the app, go straight to the app. */
function Front() {
  const signedIn = useAuth((s) => !!s.token)
  const { pathname } = useLocation()
  useEffect(() => { if (signedIn) whenIdle(warm) }, [signedIn])
  const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
  if (pathname === '/' && !signedIn && !installed) return <Suspense fallback={<div className="min-h-dvh bg-ink-950" />}><Landing /></Suspense>
  // A landlord who installed the app opens their own portal
  if (!signedIn && installed && localStorage.getItem('sms_owner_token')) return <Navigate to="/owner" replace />
  return <AppLayout />
}

const queryClient = new QueryClient({
  // A refresh that fails keeps the saved records on screen; say so once
  queryCache: new QueryCache({
    onError: (_err, query) => {
      if (query.state.data !== undefined) toast('Could not reach the server — showing the records saved on this device.', { id: 'saved-data', icon: '⚠️' })
    },
  }),
  defaultOptions: {
    // Saved data shows at once and is refreshed in the background
    queries: { retry: 1, staleTime: 20_000, refetchOnWindowFocus: true, gcTime: CACHE_MAX_AGE },
    // Saving needs the server: fail at once with a clear message when offline
    mutations: { retry: 0, networkMode: 'always' },
  },
})

const NOT_SAVED = new Set(['owner-portal', 'lease-preview', 'tenant-pick', 'reminder-preview', 'lease-default'])

keepStorage()

/** Once the app is idle, load every screen's code so the service worker keeps
 *  it on this device: later visits are instant and work without internet. */
const warm = () => { for (const load of SCREENS) void load().catch(() => undefined) }
const whenIdle = (run: () => void) => {
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback
  if (idle) idle(run); else setTimeout(run, 3000)
}

export default function App() {
  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={{
      persister, maxAge: CACHE_MAX_AGE, buster: CACHE_BUSTER,
      // Keep anything that has data, even if its last refresh failed (offline);
      // previews and pickers are throwaway and not worth the space
      dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.data !== undefined && !NOT_SAVED.has(String(q.queryKey[0])) },
    }}>
      <BrowserRouter>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/owner/*" element={<Owner />} />
            <Route element={<Front />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/rent" element={<Rent />} />
              <Route path="/payments" element={<Payments />} />
              <Route path="/utilities" element={<Utilities />} />
              <Route path="/expenses" element={<Expenses />} />
              <Route path="/maintenance" element={<Navigate to="/expenses" replace />} />
              <Route path="/properties" element={<Properties />} />
              <Route path="/properties/:id" element={<PropertyDetail />} />
              <Route path="/tenants" element={<Tenants />} />
              <Route path="/tenants/:id" element={<TenantDetail />} />
              <Route path="/leases" element={<Leases />} />
              <Route path="/owners" element={<Owners />} />
              <Route path="/reminders" element={<Reminders />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/records" element={<Records />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/help" element={<Guide />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
      <Toaster
        position="top-center"
        toastOptions={{
          duration: 4000,
          style: { background: '#111418', color: '#fff', fontSize: '14px', borderRadius: '12px', padding: '10px 14px' },
          success: { iconTheme: { primary: '#C9A227', secondary: '#111418' } },
          error: { iconTheme: { primary: '#F87171', secondary: '#111418' } },
        }}
      />
    </PersistQueryClientProvider>
  )
}
