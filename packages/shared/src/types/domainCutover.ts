// Module « Bascule onela.com » : retrait du domaine onela.com du tenant ONELA (décembre 2026).

// ── Contrôle de couverture Google ────────────────────────────────────────────

/** Un objet ONELA qui porte au moins une adresse @onela.com. */
export interface DomainCoverageRow {
  sourceKind: 'user' | 'group' | 'contact'
  sourceName: string
  sourceUpn: string | null
  /** false = compte ONELA désactivé (ancien salarié) : l'adresse reçoit peut-être encore */
  sourceEnabled: boolean | null
  /** Ses adresses @onela.com, la principale d'abord */
  addresses: string[]
  /**
   * entra : retrouvé dans Entra Ouihelp en @mig.onela.com (ou @onela.com) — Google suivra par SCIM ;
   * google : absent d'Entra Ouihelp mais présent chez Google (BAL partagée, liste → groupe) ;
   * manquante : ni l'un ni l'autre, sera rejetée une fois le MX sur Google ;
   * mis-de-cote : compte ONELA d'un salarié Ouihelp (créé pour SharePoint ou Ximi), retrouvé dans
   *   Entra Ouihelp sur un autre domaine que mig.onela.com : à supprimer, hors décompte.
   */
  status: 'entra' | 'google' | 'manquante' | 'erreur' | 'mis-de-cote'
  /** Objet Ouihelp ou Google correspondant */
  target: string | null
  detail: string | null
  /**
   * Acceptation par Gmail une fois le MX sur Google, adresse par adresse, d'après l'annuaire
   * Google (comptes, groupes, alias) :
   * ok : toutes ses adresses @onela.com existent telles quelles chez Google ;
   * a-confirmer : certaines n'existent qu'en @mig.onela.com, acceptées seulement si onela.com est
   *   déclaré chez Google comme domaine alias de mig.onela.com ;
   * refusee : au moins une adresse inconnue de Google (ou portée par un compte suspendu).
   */
  mx: 'ok' | 'a-confirmer' | 'refusee'
  /** Compte ou groupe Google qui recevra */
  mxTarget: string | null
  /** Adresses que Gmail rejettera */
  mxRefused: string[]
  /**
   * Compte ou groupe Google qui peut recevoir en alias les adresses refusées (celui qui accepte
   * déjà une autre adresse de l'objet, ou son compte Ouihelp synchronisé) ; null si inconnu.
   */
  aliasTarget: string | null
}

export interface DomainCoverage {
  generatedAt: string
  totals: {
    total: number
    entra: number
    google: number
    manquante: number
    erreur: number
    addresses: number
    /** Objets par acceptation Gmail (champ mx des lignes) */
    mxOk: number
    mxToConfirm: number
    mxRefused: number
    /** Comptes ONELA de salariés Ouihelp, hors décompte (ni manquants, ni refusés) */
    misDeCote: number
    /** Adresses refusées qu'on peut poser en alias chez Google (aliasTarget connu) */
    aliasFixable: number
  }
  warnings: string[]
  rows: DomainCoverageRow[]
}

/** Pose en alias Google des adresses @onela.com refusées (simulation ou exécution). */
export interface DomainCoverageAliasAction {
  address: string
  /** Compte ou groupe Google qui reçoit l'alias */
  target: string
  targetKind: 'user' | 'group'
  sourceName: string
  status: 'a-poser' | 'posee' | 'deja-presente' | 'ignoree' | 'erreur'
  detail: string | null
}

export interface DomainCoverageAliasResult {
  dryRun: boolean
  /** Date du contrôle de couverture sur lequel le plan est calculé */
  coverageAt: string
  actions: DomainCoverageAliasAction[]
}

// ── Inventaire / vérification (lecture seule) ────────────────────────────────

export interface DomainCutoverInventory {
  generatedAt: string
  tenant: { displayName: string; initialDomain: string }
  domain: string
  /** Le domaine est-il encore déclaré dans le tenant ONELA ? */
  domainPresent: boolean
  sync: { enabled: boolean; lastSyncAt: string | null }
  /** Sous-domaines déclarés (ex. test-mig.onela.com) : bloquent le retrait du domaine */
  subdomains: string[]
  /** Get-MgDomainNameReference, par type d'objet */
  references: Array<{ type: string; count: number }>
  /** false = lecture des références en échec : `references` vide ne veut alors rien dire */
  referencesRead: boolean
  /** Destinataires Exchange qui portent encore une adresse du domaine, par type */
  recipients: Array<{ type: string; count: number; dirSynced: number }>
  /** Comptes Entra dont l'UPN est encore sur le domaine */
  upnUsers: { total: number; dirSynced: number }
  /** Comptes supprimés (corbeille Entra) encore sur le domaine : bloquent aussi le retrait */
  deletedUsers: number
  /** Adresses SIP (Skype / Teams) sur le domaine dans Exchange : bloquent aussi le retrait */
  sipAddresses: number
  /** Applications dont un URI d'identifiant utilise le domaine (à traiter à la main) */
  applications: Array<{ displayName: string; appId: string; identifierUris: string[] }>
  warnings: string[]
  /** Liste de ce qui empêche encore le retrait du domaine (vide = retrait possible) */
  blockers: string[]
}

// ── Exécutions (simulation ou réelle) ────────────────────────────────────────

export type DomainCutoverRunKind = 'simulation' | 'execution'
export type DomainCutoverRunStatus = 'running' | 'done' | 'error' | 'interrupted'
export type DomainCutoverActionStatus = 'planned' | 'success' | 'error' | 'skipped' | 'manual'
export type DomainCutoverObjectKind = 'user' | 'recipient' | 'deleted_user' | 'application' | 'domain'

export interface DomainCutoverRunRecord {
  id: string
  kind: DomainCutoverRunKind
  status: DomainCutoverRunStatus
  /** Étape en cours, en clair (ex. « UPN des comptes Entra ») */
  phase: string | null
  total: number
  processed: number
  success: number
  errors: number
  skipped: number
  manual: number
  initiatedBy: string
  startedAt: string
  finishedAt: string | null
  errorDetails: string | null
}

export interface DomainCutoverActionRecord {
  id: string
  objectKind: DomainCutoverObjectKind
  objectType: string | null
  objectName: string
  action: string
  before: string | null
  after: string | null
  status: DomainCutoverActionStatus
  detail: string | null
  createdAt: string
}

export interface DomainCutoverRunsResponse {
  runs: DomainCutoverRunRecord[]
}

export interface DomainCutoverRunDetail {
  run: DomainCutoverRunRecord
  actions: DomainCutoverActionRecord[]
}

export interface StartDomainCutoverRunRequest {
  kind: DomainCutoverRunKind
  /** Exigé pour une exécution réelle : le nom du domaine, tapé à la main */
  confirm?: string
}

export interface RemoveDomainRequest {
  confirm: string
}

export interface RemoveDomainResponse {
  ok: boolean
  message: string
}

// ── Check-list (état coché, partagé par l'équipe) ────────────────────────────

export interface ChecklistItemState {
  itemId: string
  done: boolean
  doneBy: string | null
  doneAt: string | null
  note: string | null
}

export interface ChecklistStateResponse {
  items: ChecklistItemState[]
}

export interface UpdateChecklistItemRequest {
  done: boolean
  note?: string | null
}
