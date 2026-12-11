import { useQuery, useQueries, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { DistributionListsResponse, EntraGroupSource, EntraTenant } from '@dsi-app/shared'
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

// ── Groupes Entra ONELA / Ouihelp ────────────────────────────────────────────

/** Groupes d'un tenant, par pages de 50 (« Charger plus »). */
export function useEntraGroups(tenant: EntraTenant, q: string) {
  return useInfiniteQuery({
    queryKey: ['entra-groups', tenant, q],
    queryFn: ({ pageParam }) => distributionListsApi.entraGroups(tenant, q, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 5 * 60_000,
  })
}

const membersKey = (s: EntraGroupSource) => ['entra-group-members', s.tenant, s.id]

export function useEntraGroupMembers(source: EntraGroupSource | null) {
  return useQuery({
    queryKey: source ? membersKey(source) : ['entra-group-members', 'none'],
    queryFn: () => distributionListsApi.entraGroupMembers(source!),
    enabled: !!source,
    staleTime: 5 * 60_000,
  })
}

/** Membres de plusieurs groupes à la fois (mêmes clés que l'aperçu : rien n'est relu deux fois). */
export function useEntraGroupsMembers(sources: EntraGroupSource[]) {
  return useQueries({
    queries: sources.map((s) => ({
      queryKey: membersKey(s),
      queryFn: () => distributionListsApi.entraGroupMembers(s),
      staleTime: 5 * 60_000,
    })),
  })
}

export function useEntraToGoogle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: distributionListsApi.entraToGoogle,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: LISTS_KEY })
      qc.invalidateQueries({ queryKey: ['distribution-google-groups'] })
      qc.invalidateQueries({ queryKey: ['distribution-lists-history'] })
    },
  })
}
