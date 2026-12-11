import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { StartDomainCutoverRunRequest, UpdateChecklistItemRequest } from '@dsi-app/shared'
import { domainCutoverApi } from './api'

/** Inventaire à la demande : il interroge Graph et Exchange (une à deux minutes). */
// Inventaire et contrôle cochent côté serveur les étapes qu'ils prouvent : on relit la check-list.
export function useInventory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: domainCutoverApi.inventory,
    onSettled: () => qc.invalidateQueries({ queryKey: ['domain-cutover-checklist'] }),
  })
}

export function useCoverage() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: domainCutoverApi.coverage,
    onSettled: () => qc.invalidateQueries({ queryKey: ['domain-cutover-checklist'] }),
  })
}

export function useCoverageAliases() {
  return useMutation({ mutationFn: domainCutoverApi.coverageAliases })
}

export function useRuns() {
  return useQuery({
    queryKey: ['domain-cutover-runs'],
    queryFn: domainCutoverApi.runs,
    // Rafraîchi toutes les 3 s tant qu'une exécution tourne
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 3000 : false),
  })
}

export function useRun(id: string | null) {
  return useQuery({
    queryKey: ['domain-cutover-run', id],
    queryFn: () => domainCutoverApi.run(id!),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.run.status === 'running' ? 3000 : false),
  })
}

export function useStartRun() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: StartDomainCutoverRunRequest) => domainCutoverApi.startRun(body),
    onSettled: () => qc.invalidateQueries({ queryKey: ['domain-cutover-runs'] }),
  })
}

export function useRemoveDomain() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (confirm: string) => domainCutoverApi.removeDomain(confirm),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['domain-cutover-runs'] })
      qc.invalidateQueries({ queryKey: ['domain-cutover-checklist'] })
    },
  })
}

export function useChecklist() {
  return useQuery({
    queryKey: ['domain-cutover-checklist'],
    queryFn: domainCutoverApi.checklist,
    // L'équipe coche en parallèle : rafraîchi toutes les 30 s
    refetchInterval: 30_000,
  })
}

export function useUpdateChecklistItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ itemId, ...body }: UpdateChecklistItemRequest & { itemId: string }) =>
      domainCutoverApi.updateChecklistItem(itemId, body),
    onSettled: () => qc.invalidateQueries({ queryKey: ['domain-cutover-checklist'] }),
  })
}
