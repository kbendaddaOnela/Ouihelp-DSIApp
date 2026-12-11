import { apiClient } from '@/lib/api'
import type {
  DistributionListsResponse,
  DistributionListMembersResponse,
  DistributionListGoogleGroupsResponse,
  CreateDistributionGroupRequest,
  LinkDistributionGroupRequest,
  CopyDistributionMembersRequest,
  DistributionListActionResult,
  DistributionListHistoryResponse,
  EntraGroupsResponse,
  EntraGroupMembersResponse,
  EntraGroupSource,
  EntraTenant,
  EntraToGoogleRequest,
} from '@dsi-app/shared'

const BASE = '/distribution-lists'

export const distributionListsApi = {
  lists: (refresh: boolean) =>
    apiClient.get<DistributionListsResponse>(`${BASE}/lists${refresh ? '?refresh=1' : ''}`).then((r) => r.data),

  members: (listId: string) =>
    apiClient
      .get<DistributionListMembersResponse>(`${BASE}/lists/${encodeURIComponent(listId)}/members`)
      .then((r) => r.data),

  googleGroups: (q: string) =>
    apiClient
      .get<DistributionListGoogleGroupsResponse>(`${BASE}/google-groups?q=${encodeURIComponent(q)}`)
      .then((r) => r.data),

  create: (req: CreateDistributionGroupRequest) =>
    apiClient.post<DistributionListActionResult>(`${BASE}/create`, req).then((r) => r.data),

  link: (req: LinkDistributionGroupRequest) =>
    apiClient.post<DistributionListActionResult>(`${BASE}/link`, req).then((r) => r.data),

  copyMembers: (req: CopyDistributionMembersRequest) =>
    apiClient.post<DistributionListActionResult>(`${BASE}/copy-members`, req).then((r) => r.data),

  entraGroups: (tenant: EntraTenant, q: string, cursor: string | null) => {
    const params = new URLSearchParams({ tenant })
    if (q) params.set('q', q)
    if (cursor) params.set('cursor', cursor)
    return apiClient.get<EntraGroupsResponse>(`${BASE}/entra-groups?${params}`).then((r) => r.data)
  },

  entraGroupMembers: (s: EntraGroupSource) =>
    apiClient
      .get<EntraGroupMembersResponse>(`${BASE}/entra-groups/${s.tenant}/${encodeURIComponent(s.id)}/members`)
      .then((r) => r.data),

  entraToGoogle: (req: EntraToGoogleRequest) =>
    apiClient.post<DistributionListActionResult>(`${BASE}/entra-to-google`, req).then((r) => r.data),

  history: () => apiClient.get<DistributionListHistoryResponse>(`${BASE}/history`).then((r) => r.data),
}
