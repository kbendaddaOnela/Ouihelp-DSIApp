import { apiClient } from '@/lib/api'
import type {
  CreateXimiMigrationRequest,
  XimiMigrationRecord,
  XimiMigrationHistoryResponse,
  XimiMigrationErrorsResponse,
  XimiMigrationChangesResponse,
  XimiSourceSitesResponse,
  XimiTargetGroupsResponse,
  XimiTargetSitesResponse,
  XimiPreparation,
  XimiBulkCreateResponse,
  XimiMappingResponse,
} from '@dsi-app/shared'

export const ximiApi = {
  sourceSites: (q?: string) =>
    apiClient
      .get<XimiSourceSitesResponse>(
        `/sharepoint-ximi/source-sites${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      )
      .then((r) => r.data),

  targetSites: (q: string) =>
    apiClient
      .get<XimiTargetSitesResponse>('/sharepoint-ximi/target-sites', { params: { q } })
      .then((r) => r.data),

  prepare: (site: { id: string; name: string; webUrl: string }) =>
    apiClient
      .get<XimiPreparation>('/sharepoint-ximi/prepare', {
        params: { siteId: site.id, name: site.name, url: site.webUrl },
      })
      .then((r) => r.data),

  targetGroups: (q: string) =>
    apiClient
      .get<XimiTargetGroupsResponse>(`/sharepoint-ximi/target-groups?q=${encodeURIComponent(q)}`)
      .then((r) => r.data),

  history: ({ archived = false }: { archived?: boolean } = {}) =>
    apiClient
      .get<XimiMigrationHistoryResponse>(`/sharepoint-ximi/history?archived=${archived ? 1 : 0}`)
      .then((r) => r.data),

  create: (req: CreateXimiMigrationRequest) =>
    apiClient.post<XimiMigrationRecord>('/sharepoint-ximi', req).then((r) => r.data),

  createBulk: (sites: CreateXimiMigrationRequest[]) =>
    apiClient
      .post<XimiBulkCreateResponse>('/sharepoint-ximi/bulk', { sites })
      .then((r) => r.data),

  run: (id: string) =>
    apiClient.post<XimiMigrationRecord>(`/sharepoint-ximi/${id}/run`).then((r) => r.data),

  runAll: () =>
    apiClient.post<{ queued: number }>('/sharepoint-ximi/run-all').then((r) => r.data),

  pause: (id: string) =>
    apiClient.post<{ ok: boolean }>(`/sharepoint-ximi/${id}/pause`).then((r) => r.data),

  unstick: (id: string) =>
    apiClient.post<{ ok: boolean }>(`/sharepoint-ximi/${id}/unstick`).then((r) => r.data),

  // Le nom du champ est au PLURIEL : l'API attend une liste, un site mutualisé
  // portant plusieurs groupes. Au singulier, la liste fournie était ignorée.
  retryPermissions: (id: string, dynamicGroupNames?: string[]) =>
    apiClient
      .post<XimiMigrationRecord>(
        `/sharepoint-ximi/${id}/retry-permissions`,
        dynamicGroupNames?.length ? { dynamicGroupNames } : {},
      )
      .then((r) => r.data),

  retryFolderPermissions: (id: string) =>
    apiClient
      .post<XimiMigrationRecord>(`/sharepoint-ximi/${id}/retry-folder-permissions`)
      .then((r) => r.data),

  rename: (id: string, label: string) =>
    apiClient.patch<XimiMigrationRecord>(`/sharepoint-ximi/${id}`, { label }).then((r) => r.data),

  setAlias: (id: string, targetSiteAlias: string) =>
    apiClient
      .patch<XimiMigrationRecord>(`/sharepoint-ximi/${id}`, { targetSiteAlias })
      .then((r) => r.data),

  archive: (id: string) =>
    apiClient.post<XimiMigrationRecord>(`/sharepoint-ximi/${id}/archive`).then((r) => r.data),

  unarchive: (id: string) =>
    apiClient.post<XimiMigrationRecord>(`/sharepoint-ximi/${id}/unarchive`).then((r) => r.data),

  remove: (id: string) => apiClient.delete(`/sharepoint-ximi/${id}`).then((r) => r.data),

  errors: (id: string) =>
    apiClient
      .get<XimiMigrationErrorsResponse>(`/sharepoint-ximi/${id}/errors`)
      .then((r) => r.data),

  changes: (id: string) =>
    apiClient
      .get<XimiMigrationChangesResponse>(`/sharepoint-ximi/${id}/changes`)
      .then((r) => r.data),

  mapping: () =>
    apiClient.get<XimiMappingResponse>('/sharepoint-ximi/mapping').then((r) => r.data),
}
