import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { mailboxDelegationApi } from './api'

export function useMailboxSearch(query: string) {
  return useQuery({
    queryKey: ['mailbox-delegation-search', query],
    queryFn: () => mailboxDelegationApi.search(query),
    enabled: query.trim().length >= 2,
    staleTime: 60_000,
  })
}

export function useMailboxDetail(email: string | null) {
  return useQuery({
    queryKey: ['mailbox-delegation-mailbox', email],
    queryFn: () => mailboxDelegationApi.mailbox(email!),
    enabled: !!email,
    staleTime: 0,
  })
}

export function useDelegatedMailboxes() {
  return useQuery({
    queryKey: ['mailbox-delegation-delegations'],
    queryFn: mailboxDelegationApi.delegations,
  })
}

export function useMailboxDelegationHistory() {
  return useQuery({
    queryKey: ['mailbox-delegation-history'],
    queryFn: mailboxDelegationApi.history,
  })
}

/** Après un ajout ou un retrait, tout ce qui montre des délégations est relu. */
function useInvalidateAll() {
  const qc = useQueryClient()
  return (email: string) => {
    qc.invalidateQueries({ queryKey: ['mailbox-delegation-mailbox', email] })
    qc.invalidateQueries({ queryKey: ['mailbox-delegation-delegations'] })
    qc.invalidateQueries({ queryKey: ['mailbox-delegation-history'] })
  }
}

export function useAddMailboxDelegate() {
  const invalidate = useInvalidateAll()
  return useMutation({
    mutationFn: mailboxDelegationApi.addDelegate,
    onSettled: (_d, _e, vars) => invalidate(vars.email),
  })
}

export function useRemoveMailboxDelegate() {
  const invalidate = useInvalidateAll()
  return useMutation({
    mutationFn: ({ email, delegate }: { email: string; delegate: string }) =>
      mailboxDelegationApi.removeDelegate(email, delegate),
    onSettled: (_d, _e, vars) => invalidate(vars.email),
  })
}
