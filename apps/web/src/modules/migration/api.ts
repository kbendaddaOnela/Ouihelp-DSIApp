import { apiClient } from '@/lib/api'
import type {
  SearchOnelaUsersResponse,
  MigrateUsersRequest,
  MigrateExistingRequest,
  MigrateUsersResponse,
  MigrationHistoryResponse,
  MigratedUpnsResponse,
  MigrationRecord,
} from '@dsi-app/shared'

export const migrationApi = {
  search: (q: string) =>
    apiClient
      .get<SearchOnelaUsersResponse>(`/migration/search?q=${encodeURIComponent(q)}`)
      .then((r) => r.data),

  run: (req: MigrateUsersRequest) =>
    apiClient.post<MigrateUsersResponse>('/migration/run', req).then((r) => r.data),

  runExisting: (req: MigrateExistingRequest) =>
    apiClient.post<MigrateUsersResponse>('/migration/run-existing', req).then((r) => r.data),

  history: ({ archived = false, page = 1 }: { archived?: boolean; page?: number } = {}) =>
    apiClient
      .get<MigrationHistoryResponse>(`/migration/history?archived=${archived ? 1 : 0}&page=${page}`)
      .then((r) => r.data),

  migratedUpns: () =>
    apiClient.get<MigratedUpnsResponse>('/migration/migrated-upns').then((r) => r.data),

  addGoogleAlias: (id: string, alias?: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/google-alias`, alias ? { alias } : {}).then((r) => r.data),

  activateNewFormat: (id: string) =>
    apiClient
      .post<{
        ok: boolean
        alias: string
        aliasAdded: boolean
        sendAsAdded: boolean
        setAsDefault: boolean
        warnings: string[]
      }>(`/migration/${id}/activate-new-format`)
      .then((r) => r.data),

  migrateMail: (id: string, order: 'asc' | 'desc' = 'desc', beforeDays?: number | null) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/migrate-mail`, { order, beforeDays: beforeDays ?? undefined }).then((r) => r.data),

  // Envoi des accès (login + mdp temporaire) par e-mail à l'utilisateur.
  sendCredentials: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/send-credentials`).then((r) => r.data),

  // Envoi groupé des accès : par agence (agencyGroupId) ou par région (region).
  sendCredentialsBulk: (params: { agencyGroupId?: string; region?: string; force?: boolean }) =>
    apiClient
      .post<{ sent: number; skipped: number; notReady: number; failed: Array<{ upn: string; error: string }> }>('/migration/send-credentials-bulk', params)
      .then((r) => r.data),

  // Application de la signature Gmail (par carte).
  applySignature: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/apply-signature`).then((r) => r.data),

  // Application groupée des signatures : par agence ou par région.
  applySignatureBulk: (params: { agencyGroupId?: string; region?: string; force?: boolean }) =>
    apiClient
      .post<{ applied: number; skipped: number; notReady: number; failed: Array<{ upn: string; error: string }> }>('/migration/apply-signature-bulk', params)
      .then((r) => r.data),

  migrateCalendar: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/migrate-calendar`).then((r) => r.data),

  migrateContacts: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/migrate-contacts`).then((r) => r.data),

  checkGoogle: (id: string) =>
    apiClient.get<{ exists: boolean; email: string | null }>(`/migration/${id}/check-google`).then((r) => r.data),

  // ── Licences Google Workspace ──
  licenseSkus: () =>
    apiClient
      .get<{ skus: Array<{ productId: string; skuId: string; name: string; used: number; total: number | null; remaining: number | null }> }>('/migration/license-skus')
      .then((r) => r.data.skus),

  // Stats LIVE depuis les tenants (ONELA Graph + Google Directory) + licences dispo.
  liveStats: () =>
    apiClient
      .get<{
        onelaTotal: number | null
        onelaByDept: Record<string, number> | null
        googleMigrated: number | null
        activeMigrations: number | null
        licenses: {
          totalSeats: number
          totalUsed: number
          totalRemaining: number
          perSku: Array<{ skuId: string; name: string; total: number; used: number; remaining: number }>
        } | null
        errors: string[]
      }>('/migration/live-stats')
      .then((r) => r.data),

  // Arbre agences par région (effectifs + statut), pour la migration des agences.
  agenciesTree: (fresh = false) =>
    apiClient
      .get<{
        regions: Array<{
          label: string
          total: number
          done: number
          in_progress: number
          agencies: Array<{ code: string; name: string; groupId: string; total: number; done: number; in_progress: number }>
        }>
        errors: string[]
        cachedAt: number
      }>(`/migration/agencies-tree${fresh ? '?fresh=1' : ''}`)
      .then((r) => r.data),

  // Membres détaillés d'un groupe ONELA (pour sélection avant lancement).
  groupMembers: (groupId: string) =>
    apiClient
      .get<{
        users: Array<{
          id: string
          displayName: string
          givenName: string
          surname: string
          upn: string
          email: string
          department: string | null
          jobTitle: string | null
          migrationStatus: 'done' | 'active' | 'none'
        }>
      }>(`/migration/group-members/${encodeURIComponent(groupId)}`)
      .then((r) => r.data.users),

  // Effectifs par service, recomptés en direct depuis les groupes de sécurité ONELA.
  serviceGroupCounts: () =>
    apiClient
      .get<{
        rows: Array<{ label: string; groupId: string; total: number; done: number; in_progress: number }>
        errors: string[]
      }>('/migration/service-group-counts')
      .then((r) => r.data),

  // Définit (total = nombre) ou efface (total = null) le total de sièges d'une licence.
  setLicenseQuota: (skuId: string, total: number | null) =>
    apiClient.put<{ ok: boolean }>('/migration/license-quotas', { skuId, total }).then((r) => r.data),

  assignLicense: (id: string, productId: string, skuId: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/assign-license`, { productId, skuId }).then((r) => r.data),

  fetchErrors: (id: string, phase: 'mail' | 'calendar' | 'contacts') =>
    apiClient.get<{
      phase: string
      errors: Array<{ id: number; graphId: string; internetMessageId?: string | null; iCalUid?: string | null; errorDetails: string | null; createdAt: string }>
    }>(`/migration/${id}/errors/${phase}`).then((r) => r.data),

  downloadErrorsUrl: (id: string, phase: 'mail' | 'calendar' | 'contacts') =>
    `/migration/${id}/errors/${phase}/download`,

  archive: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/archive`).then((r) => r.data),

  unarchive: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/unarchive`).then((r) => r.data),

  remove: (id: string) =>
    apiClient.delete(`/migration/${id}`).then((r) => r.data),

  stop: (id: string, phase: 'mail' | 'calendar' | 'contacts') =>
    apiClient.post<MigrationRecord>(`/migration/${id}/stop/${phase}`).then((r) => r.data),

  reset: (id: string, phase: 'mail' | 'calendar' | 'contacts') =>
    apiClient.post<MigrationRecord>(`/migration/${id}/reset/${phase}`).then((r) => r.data),

  relabelMail: (id: string) =>
    apiClient.post<{ message: string }>(`/migration/${id}/relabel-mail`).then((r) => r.data),

  dedupeMail: (id: string) =>
    apiClient.post<{ message: string }>(`/migration/${id}/dedupe-mail`).then((r) => r.data),

  retryMailErrors: (id: string) =>
    apiClient.post<{ message: string; count: number }>(`/migration/${id}/retry-errors/mail`).then((r) => r.data),

  resumeFullMail: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/resume-full`).then((r) => r.data),

  moveOu: (id: string) =>
    apiClient.post<MigrationRecord>(`/migration/${id}/move-ou`).then((r) => r.data),

  setForwarding: (id: string) =>
    apiClient.post<{ success: boolean; forwardTo: string }>(`/migration/${id}/forwarding`).then((r) => r.data),

  removeForwarding: (id: string) =>
    apiClient.delete<{ success: boolean }>(`/migration/${id}/forwarding`).then((r) => r.data),

  checkForwarding: (id: string) =>
    apiClient.get<{ active: boolean; forwardTo: string | null }>(`/migration/${id}/forwarding`).then((r) => r.data),

  // ── Annuaire ONELA partagé (step 8) ──
  pushOnelaContacts: (migrationId: string) =>
    apiClient.post<{ message: string; total: number }>(`/onela-contacts/push/${migrationId}`).then((r) => r.data),

  // Retire les contacts ONELA (libellé « ONELA ») du compte Google du user. Irréversible.
  removeOnelaContacts: (migrationId: string) =>
    apiClient
      .delete<{ message: string; deleted: number; errors: number; matched: number; groupDeleted: boolean; hadGroup: boolean }>(`/onela-contacts/push/${migrationId}`)
      .then((r) => r.data),

  // Intègre les listes de diffusion ONELA (libellé « Listes de diffusion ONELA ») dans le compte du user.
  pushDistributionLists: (migrationId: string) =>
    apiClient
      .post<{ message: string; total: number }>(`/onela-contacts/distribution-lists/push/${migrationId}`)
      .then((r) => r.data),
}

export const onelaContactsApi = {
  importCSV: (csv: string) =>
    apiClient
      .post<{ imported: number; inserted: number; updated: number; excluded: number; malformed: number }>('/onela-contacts/import', { csv })
      .then((r) => r.data),

  stats: () =>
    apiClient.get<{ count: number }>('/onela-contacts/stats').then((r) => r.data),

  // Retire les contacts ONELA de TOUS les comptes migrés (arrière-plan). Irréversible.
  removeAll: () =>
    apiClient.post<{ message: string; accounts: number }>('/onela-contacts/remove-all').then((r) => r.data),

  // Intègre les listes de diffusion ONELA sur TOUS les comptes migrés (arrière-plan).
  pushDistributionListsAll: () =>
    apiClient.post<{ message: string; accounts: number }>('/onela-contacts/distribution-lists/push-all').then((r) => r.data),
}

export interface MigrationStats {
  totals: { total: number; pending: number; in_progress: number; done: number }
  byDept: Array<{ department: string; total: number; done: number; in_progress: number }>
  byOffice: Array<{ office: string; total: number; done: number; in_progress: number }>
}

export const migrationTargetsApi = {
  importCSV: (csv: string) =>
    apiClient.post<{ imported: number; inserted: number; updated: number }>('/migration-targets/import', { csv }).then((r) => r.data),

  stats: () =>
    apiClient.get<MigrationStats>('/migration-targets/stats').then((r) => r.data),

  resetDone: () =>
    apiClient.post<{ ok: boolean }>('/migration-targets/reset-done').then((r) => r.data),
}
