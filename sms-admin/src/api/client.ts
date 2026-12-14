import axios from 'axios'

export const api = axios.create({
  // Set VITE_API_URL per environment (.env locally, Vercel project env in production)
  baseURL: import.meta.env.VITE_API_URL || 'https://nexgen-sms-api.vercel.app',
  timeout: 15000,
})

api.interceptors.request.use(config => {
  const token = localStorage.getItem('admin_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

api.interceptors.response.use(
  res => res,
  err => {
    if (err.response?.status === 401) {
      localStorage.removeItem('admin_token')
      localStorage.removeItem('admin_user')
      window.location.href = '/login'
    }
    return Promise.reject(err)
  }
)
