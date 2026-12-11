import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { DistributionListsResponse } from '@dsi-app/shared'
import { distributionListsApi } from './api'

const LISTS_KEY = ['distribution-lists']

/** Inventaire (gardé 10 min côté API). `refresh` force la relecture d'ONELA et de Google. */
export function useDistributionLists() {
  return useQuery({
    queryKey: LISTS_KEY,
    queryFn: () => distributionListsApi.lists(false),
    staleTime: 5 * 60_000,
  })
}

export function useRefreshDistributionLists() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => distributionListsApi.lists(true),
    onSuccess: (data: DistributionListsResponse) => qc.setQueryData(LISTS_KEY, data),
  })
}

export function useDistributionListMembers(listId: string | null) {
  return useQuery({
    queryKey: ['distribution-list-members', listId],
    queryFn: () => distributionListsApi.members(listId!),
    enabled: !!listId,
    staleTime: 0,
  })
}

export function useGoogleGroupSearch(q: string) {
  return useQuery({
    queryKey: ['distribution-google-groups', q],
    queryFn: () => distributionListsApi.googleGroups(q),
    enabled: q.trim().length >= 2,
    staleTime: 60_000,
  })
}

export function useDistributionHistory() {
  return useQuery({ queryKey: ['distribution-lists-history'], queryFn: distributionListsApi.history })
}

/** Après une action, l'API a relu l'annuaire Google : on relit l'inventaire (cache serveur), les membres et le journal. */
function useInvalidate() {
  const qc = useQueryClient()
  return (listId: string) => {
    qc.invalidateQueries({ queryKey: LISTS_KEY })
    qc.invalidateQueries({ queryKey: ['distribution-list-members', listId] })
    qc.invalidateQueries({ queryKey: ['distribution-lists-history'] })
  }
}

export function useCreateDistributionGroup() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: distributionListsApi.create, onSettled: (_d, _e, v) => invalidate(v.listId) })
}

export function useLinkDistributionGroup() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: distributionListsApi.link, onSettled: (_d, _e, v) => invalidate(v.listId) })
}

export function useCopyDistributionMembers() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: distributionListsApi.copyMembers, onSettled: (_d, _e, v) => invalidate(v.listId) })
}
