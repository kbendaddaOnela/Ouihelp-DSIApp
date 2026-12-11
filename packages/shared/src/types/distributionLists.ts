// Module « Listes de diffusion » : listes Exchange du tenant ONELA → Google Groups.

/**
 * Comment la liste est alimentée :
 *  - `groupe-dynamique` : membres recopiés depuis un groupe dynamique Entra ONELA (table de la DSI) ;
 *  - `dynamique` : liste de distribution dynamique Exchange (filtre de destinataires) ;
 *  - `directs`   : membres ajoutés un à un (utilisateurs, contacts) ;
 *  - `groupes`   : uniquement d'autres groupes imbriqués ;
 *  - `mixte`     : membres directs ET groupes imbriqués ;
 *  - `vide`      : aucun membre ;
 *  - `inconnu`   : membres non lus (erreur Graph).
 */
export type DistributionListFeed = 'groupe-dynamique' | 'dynamique' | 'directs' | 'groupes' | 'mixte' | 'vide' | 'inconnu'

/**
 * Rapprochement avec Google :
 *  - `migree`   : un groupe Google porte déjà l'adresse ONELA (adresse principale ou alias) ;
 *  - `sans-alias` : un groupe Google a la même partie locale ou le même nom, mais pas l'adresse ONELA ;
 *  - `absente`  : aucun groupe Google correspondant.
 */
export type DistributionListGoogleStatus = 'migree' | 'sans-alias' | 'absente'

export interface DistributionListGoogleGroup {
  email: string
  name: string
  aliases: string[]
  membersCount: number | null
}

export interface DistributionListMemberRef {
  displayName: string
  email: string | null
}

/** Comparaison des membres : groupe dynamique ONELA vs membres réellement affectés à la liste. */
export interface DistributionListComparison {
  /** Groupe comparé à la liste : le groupe dynamique ONELA, sinon le groupe Ouihelp */
  comparedWith: 'onela' | 'ouihelp'
  groupName: string
  both: number
  /** Dans le groupe dynamique mais pas dans la liste */
  onlyInGroup: number
  /** Dans la liste mais pas dans le groupe dynamique */
  onlyInList: number
}

/** Groupe dynamique qui alimente la liste, et son équivalent Ouihelp / Google. */
export interface DistributionListDynamicGroup {
  /** null : la liste n'a pas de groupe dynamique ONELA, seulement un groupe Ouihelp */
  onela: {
    id: string
    name: string
    found: boolean
    membershipRule: string | null
    membersCount: number | null
    error: string | null
  } | null
  comparison: DistributionListComparison | null
  ouihelp: {
    expectedName: string
    found: { id: string; displayName: string; mail: string | null; membershipRule: string | null } | null
    membersCount: number | null
    error: string | null
  }
  /** Groupe Google issu de la synchro SCIM du groupe Ouihelp */
  google: (DistributionListGoogleGroup & { matchedBy: 'adresse' | 'nom' }) | null
}

export interface DistributionListSummary {
  /** Identifiant Exchange (Guid) */
  id: string
  displayName: string
  primarySmtpAddress: string
  /** Adresses @onela.com de la liste (celles à porter en alias chez Google) */
  onelaAddresses: string[]
  /** Type Exchange (MailUniversalDistributionGroup, MailUniversalSecurityGroup, DynamicDistributionGroup…) */
  recipientType: string
  feed: DistributionListFeed
  /** Membres directs (hors groupes imbriqués) ; null pour une liste dynamique ou non lue */
  directMembersCount: number | null
  /** Groupes imbriqués (nom affiché) */
  nestedGroups: string[]
  /** Filtre des listes dynamiques (RecipientFilter Exchange) */
  recipientFilter: string | null
  /** true si la liste accepte des expéditeurs extérieurs à l'organisation */
  acceptsExternalSenders: boolean
  hiddenFromAddressLists: boolean
  managedBy: string[]
  membersError: string | null
  /** Groupe dynamique qui alimente la liste (null : liste hors table DSI) */
  dynamicGroup: DistributionListDynamicGroup | null
  google: {
    status: DistributionListGoogleStatus
    /** Groupe retenu (adresse ONELA portée, ou meilleur candidat) */
    group: DistributionListGoogleGroup | null
    /** Pourquoi ce groupe a été retenu */
    matchedBy: 'groupe-dynamique' | 'adresse' | 'partie-locale' | 'nom' | null
    /** Adresses ONELA déjà prises chez Google par un AUTRE objet (utilisateur ou autre groupe) */
    conflicts: Array<{ address: string; usedBy: string; type: 'user' | 'group' }>
  }
}

export interface DistributionListsResponse {
  lists: DistributionListSummary[]
  /** Domaine proposé pour l'adresse des groupes créés */
  googleDomain: string
  generatedAt: string
  warnings: string[]
}

export interface DistributionListMember {
  displayName: string
  email: string | null
  kind: 'utilisateur' | 'groupe' | 'contact' | 'autre'
  /** Correspondance Google de ce membre (utilisateur ou groupe), null si introuvable */
  google: { email: string; type: 'user' | 'group' } | null
}

export interface DistributionListMembersResponse {
  listId: string
  members: DistributionListMember[]
  /** Membres actuels de la liste dynamique (instantané calculé par Exchange) */
  dynamicSnapshot: boolean
  /** Membres déjà présents dans le groupe Google rapproché (adresses en minuscules) */
  googleMembers: string[] | null
  /** Écarts entre le groupe dynamique ONELA et la liste (null : pas de groupe dynamique) */
  comparison: {
    comparedWith: 'onela' | 'ouihelp'
    groupName: string
    onlyInGroup: DistributionListMemberRef[]
    onlyInList: DistributionListMemberRef[]
    both: number
    error: string | null
  } | null
  error: string | null
}

export interface CreateDistributionGroupRequest {
  listId: string
  /** Adresse principale du groupe Google à créer */
  groupEmail: string
  name: string
  description?: string
  /** Recopie les membres résolus chez Google */
  copyMembers: boolean
}

export interface DistributionListActionResult {
  groupEmail: string
  created: boolean
  aliasesAdded: string[]
  aliasesAlreadyPresent: string[]
  membersAdded: number
  membersAlreadyPresent: number
  /** Membres non ajoutés (introuvables chez Google ou refusés), avec la raison */
  membersSkipped: Array<{ email: string; reason: string }>
  warnings: string[]
}

export interface LinkDistributionGroupRequest {
  listId: string
  /** Groupe Google existant qui doit porter les adresses ONELA en alias */
  groupEmail: string
  /** Aligne « qui peut écrire » et la visibilité dans l'annuaire sur la liste Exchange (défaut : oui) */
  applySendSettings?: boolean
}

export interface CopyDistributionMembersRequest {
  listId: string
  groupEmail: string
}

export interface DistributionListGoogleGroupsResponse {
  groups: DistributionListGoogleGroup[]
}

export type DistributionListActionType = 'create_group' | 'add_alias' | 'copy_members'

export interface DistributionListActionRecord {
  id: string
  listEmail: string
  listName: string | null
  action: DistributionListActionType
  googleGroupEmail: string
  detail: string | null
  status: 'success' | 'error'
  errorDetails: string | null
  initiatedBy: string
  createdAt: string
}

export interface DistributionListHistoryResponse {
  actions: DistributionListActionRecord[]
}
