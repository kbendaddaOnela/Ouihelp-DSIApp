// Types du module Délégation des boîtes mails (Gmail)

export type MailboxDelegationActionType = 'add_delegate' | 'remove_delegate'

/** Compte Google trouvé par la recherche (annuaire Admin SDK). */
export interface MailboxDelegationGoogleUser {
  id: string
  primaryEmail: string
  displayName: string
  suspended: boolean
  orgUnitPath: string
  aliases: string[]
}

export interface MailboxDelegationSearchResponse {
  users: MailboxDelegationGoogleUser[]
}

export interface MailboxDelegate {
  delegateEmail: string
  /** Nom affiché dans l'annuaire Google (null si la lecture a échoué) */
  displayName: string | null
  /** Statut Gmail : accepted, pending, rejected, expired */
  verificationStatus: string | null
}

/** Boîte sélectionnée et ses délégations, relues en direct dans Gmail. */
export interface MailboxDelegationDetail {
  mailbox: MailboxDelegationGoogleUser & { isMailboxSetup: boolean }
  delegates: MailboxDelegate[]
  /** Renseigné si la boîte n'est pas délégable ou si la lecture Gmail a échoué */
  delegatesError: string | null
}

export interface AddMailboxDelegateRequest {
  /** Boîte à déléguer (adresse Google primaire ou alias) */
  email: string
  /** Utilisateur Google qui reçoit l'accès (primaire ou alias) */
  delegateEmail: string
}

export interface AddMailboxDelegateResponse {
  delegateEmail: string
  created: boolean
  verificationStatus: string | null
}

/** Boîte déléguée depuis le module, avec ses délégations actuelles (lues dans Gmail). */
export interface DelegatedMailbox {
  email: string
  displayName: string | null
  delegates: Array<{ delegateEmail: string; verificationStatus: string | null }>
  /** Renseigné si la lecture Gmail a échoué (délégués alors déduits du journal) */
  error: string | null
}

export interface MailboxDelegationsResponse {
  mailboxes: DelegatedMailbox[]
}

export interface MailboxDelegationActionRecord {
  id: string
  mailboxEmail: string
  mailboxDisplayName: string | null
  action: MailboxDelegationActionType
  delegateEmail: string
  status: 'success' | 'error'
  errorDetails: string | null
  initiatedBy: string
  createdAt: string
}

export interface MailboxDelegationHistoryResponse {
  actions: MailboxDelegationActionRecord[]
}
