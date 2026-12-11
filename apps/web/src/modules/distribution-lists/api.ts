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

  history: () => apiClient.get<DistributionListHistoryResponse>(`${BASE}/history`).then((r) => r.data),
}
