import { useQuery } from '@tanstack/react-query'
import { get } from './api'
import type { AgentProfile, Bank, Owner, PayInfo, Property } from './types'

export const useProperties = () =>
  useQuery({ queryKey: ['properties'], queryFn: () => get<Property[]>('/api/properties') })

export const useProperty = (id: string | undefined) =>
  useQuery({ queryKey: ['property', id], queryFn: () => get<Property>(`/api/properties/${id}`), enabled: !!id })

export const useOwners = () =>
  useQuery({ queryKey: ['owners'], queryFn: () => get<Owner[]>('/api/owners') })

export const useProfile = () =>
  useQuery({ queryKey: ['profile'], queryFn: () => get<AgentProfile>('/api/agents/profile'), staleTime: 60_000 })

export const usePayInfo = () =>
  useQuery({ queryKey: ['pay-info'], queryFn: () => get<PayInfo>('/api/meta/payments'), staleTime: 5 * 60_000 })

export const useBanks = () =>
  useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/meta/banks'), staleTime: Infinity })
