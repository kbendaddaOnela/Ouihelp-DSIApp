import { apiClient } from '@/lib/api'
import type {
  MailboxDelegationSearchResponse,
  MailboxDelegationDetail,
  AddMailboxDelegateRequest,
  AddMailboxDelegateResponse,
  MailboxDelegationsResponse,
  MailboxDelegationHistoryResponse,
} from '@dsi-app/shared'

const BASE = '/mailbox-delegation'

export const mailboxDelegationApi = {
  search: (q: string) =>
    apiClient.get<MailboxDelegationSearchResponse>(`${BASE}/search?q=${encodeURIComponent(q)}`).then((r) => r.data),

  mailbox: (email: string) =>
    apiClient.get<MailboxDelegationDetail>(`${BASE}/mailbox?email=${encodeURIComponent(email)}`).then((r) => r.data),

  addDelegate: (req: AddMailboxDelegateRequest) =>
    apiClient.post<AddMailboxDelegateResponse>(`${BASE}/delegates`, req).then((r) => r.data),

  removeDelegate: (email: string, delegate: string) =>
    apiClient
      .delete(`${BASE}/delegates?email=${encodeURIComponent(email)}&delegate=${encodeURIComponent(delegate)}`)
      .then((r) => r.data),

  delegations: () => apiClient.get<MailboxDelegationsResponse>(`${BASE}/delegations`).then((r) => r.data),

  history: () => apiClient.get<MailboxDelegationHistoryResponse>(`${BASE}/history`).then((r) => r.data),
}
