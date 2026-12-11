import { apiClient } from '@/lib/api'
import type {
  DomainCoverage,
  DomainCoverageAliasResult,
  DomainCutoverInventory,
  DomainCutoverRunsResponse,
  DomainCutoverRunDetail,
  StartDomainCutoverRunRequest,
  RemoveDomainResponse,
  ChecklistStateResponse,
  ChecklistItemState,
  UpdateChecklistItemRequest,
} from '@dsi-app/shared'

export const domainCutoverApi = {
  inventory: () =>
    apiClient.get<DomainCutoverInventory>('/domain-cutover/inventory', { timeout: 180_000 }).then((r) => r.data),

  // Lent (une lecture Google par adresse) : appelé à la demande, jamais en tâche de fond.
  coverage: () => apiClient.get<DomainCoverage>('/domain-cutover/coverage', { timeout: 220_000 }).then((r) => r.data),

  // Pose en alias Google des adresses refusées : dryRun = plan seul
  coverageAliases: (dryRun: boolean) =>
    apiClient
      .post<DomainCoverageAliasResult>('/domain-cutover/coverage/aliases', { dryRun }, { timeout: 300_000 })
      .then((r) => r.data),

  runs: () => apiClient.get<DomainCutoverRunsResponse>('/domain-cutover/runs').then((r) => r.data.runs),

  run: (id: string) => apiClient.get<DomainCutoverRunDetail>(`/domain-cutover/runs/${id}`).then((r) => r.data),

  startRun: (body: StartDomainCutoverRunRequest) =>
    apiClient.post<{ id: string }>('/domain-cutover/runs', body, { timeout: 60_000 }).then((r) => r.data),

  removeDomain: (confirm: string) =>
    apiClient
      .post<RemoveDomainResponse>('/domain-cutover/remove-domain', { confirm }, { timeout: 180_000 })
      .then((r) => r.data),

  checklist: () => apiClient.get<ChecklistStateResponse>('/domain-cutover/checklist').then((r) => r.data.items),

  updateChecklistItem: (itemId: string, body: UpdateChecklistItemRequest) =>
    apiClient.put<ChecklistItemState>(`/domain-cutover/checklist/${itemId}`, body).then((r) => r.data),
}
