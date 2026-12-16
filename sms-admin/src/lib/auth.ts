import { create } from 'zustand'

export interface SessionUser {
  id: string; email: string; firstName: string; lastName: string; role: string; agentId: string
  /** Signed in with a temporary password: only My account opens until it is changed */
  mustChangePassword?: boolean
}

interface AuthState {
  user: SessionUser | null
  token: string | null
  setAuth: (user: SessionUser, token: string) => void
  clear: () => void
}

function readUser(): SessionUser | null {
  try { return JSON.parse(localStorage.getItem('admin_user') ?? 'null') } catch { return null }
}

export const useAuth = create<AuthState>((set) => ({
  token: localStorage.getItem('admin_token'),
  user: readUser(),
  setAuth: (user, token) => {
    localStorage.setItem('admin_token', token)
    localStorage.setItem('admin_user', JSON.stringify(user))
    set({ user, token })
  },
  clear: () => {
    localStorage.removeItem('admin_token')
    localStorage.removeItem('admin_user')
    set({ user: null, token: null })
  },
}))
