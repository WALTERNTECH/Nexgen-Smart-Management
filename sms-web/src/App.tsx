import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'react-hot-toast'
import { AppLayout } from './components/AppLayout'
import { Loading } from './components/ui'
import { LoginPage, RegisterPage } from './pages/AuthPages'
import DashboardPage from './pages/DashboardPage'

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
const Reminders = lazy(() => import('./pages/SettingsPages').then((m) => ({ default: m.RemindersPage })))
const Settings = lazy(() => import('./pages/SettingsPages').then((m) => ({ default: m.SettingsPage })))

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 20_000, refetchOnWindowFocus: true },
    mutations: { retry: 0 },
  },
})

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route element={<AppLayout />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/rent" element={<Rent />} />
              <Route path="/payments" element={<Payments />} />
              <Route path="/utilities" element={<Utilities />} />
              <Route path="/expenses" element={<Expenses />} />
              <Route path="/maintenance" element={<Navigate to="/expenses" replace />} />
              <Route path="/properties" element={<Properties />} />
              <Route path="/properties/:id" element={<PropertyDetail />} />
              <Route path="/tenants" element={<Tenants />} />
              <Route path="/owners" element={<Owners />} />
              <Route path="/reminders" element={<Reminders />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/records" element={<Records />} />
              <Route path="/settings" element={<Settings />} />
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
    </QueryClientProvider>
  )
}
