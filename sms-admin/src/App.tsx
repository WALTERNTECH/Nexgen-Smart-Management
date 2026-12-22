import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'react-hot-toast'
import { AdminLayout } from './components/AdminLayout'
import { AccountPage, MessagingPage, MoneyPage, OtherPaymentsPage } from './pages/OperationsPages'
import { ChargesPage, SettlementsPage, StatementPage } from './pages/MoneyOpsPages'
import { AdminsPage, AgentsPage, DashboardPage, LoginPage, MpesaPage, PaymentsPage, PayoutsPage, UnmatchedPage } from './pages/AdminPages'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 }, mutations: { retry: 0 } } })

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<AdminLayout />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/mpesa" element={<MpesaPage />} />
            <Route path="/payouts" element={<PayoutsPage />} />
            <Route path="/unmatched" element={<UnmatchedPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/payments" element={<PaymentsPage />} />
            <Route path="/admins" element={<AdminsPage />} />
            <Route path="/money" element={<MoneyPage />} />
            <Route path="/statement" element={<StatementPage />} />
            <Route path="/charges" element={<ChargesPage />} />
            <Route path="/settlements" element={<SettlementsPage />} />
            <Route path="/other-payments" element={<OtherPaymentsPage />} />
            <Route path="/messaging" element={<MessagingPage />} />
            <Route path="/account" element={<AccountPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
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
