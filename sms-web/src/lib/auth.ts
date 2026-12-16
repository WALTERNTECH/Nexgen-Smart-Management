import { create } from 'zustand'

export interface SessionUser {
  id: string; email: string; firstName: string; lastName: string; role: string; agentId: string
  /** The administrator reset the password: a new one must be chosen first */
  mustChangePassword?: boolean
}

interface AuthState {
  user: SessionUser | null
  token: string | null
  setAuth: (user: SessionUser, token: string) => void
  clear: () => void
}

function readUser(): SessionUser | null {
  try { return JSON.parse(localStorage.getItem('sms_user') ?? 'null') } catch { return null }
}

export const useAuth = create<AuthState>((set) => ({
  token: localStorage.getItem('sms_token'),
  user: readUser(),
  setAuth: (user, token) => {
    localStorage.setItem('sms_token', token)
    localStorage.setItem('sms_user', JSON.stringify(user))
    set({ user, token })
  },
  clear: () => {
    localStorage.removeItem('sms_token')
    localStorage.removeItem('sms_user')
    set({ user: null, token: null })
  },
}))
