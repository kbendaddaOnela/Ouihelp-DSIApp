/**
 * Migration SharePoint Ximi : sites d'AGENCE du tenant SharePoint ONELA vers des
 * sites équivalents du tenant SharePoint Ouihelp.
 *
 * Différences fondamentales avec le module `sharepoint-migration` (→ Google Drive) :
 *  - la cible est SharePoint, pas Google Drive : on peut donc utiliser l'API
 *    `delta` de Graph côté source, qui rapporte AUSSI les suppressions, les
 *    renommages et les déplacements (le module Drive ne synchronise que le contenu) ;
 *  - un site cible est CRÉÉ par l'app (site de communication via SPSiteManager)
 *    puis partagé au groupe dynamique de l'agence ;
 *  - la sortie attendue est un TABLEAU DE MAPPAGE (site ONELA ↔ site Ouihelp)
 *    remis à Ximi pour qu'ils repointent les URL dans leur application.
 */

/** Statut global d'une migration de site */
export type XimiMigrationStatus = 'pending' | 'running' | 'paused' | 'success' | 'error'

/** Statut d'une étape ponctuelle (création du site, attribution des droits) */
export type XimiStepStatus = 'pending' | 'running' | 'success' | 'error' | 'skipped'

/** Un site SharePoint découvert sur le tenant ONELA */
export interface XimiSourceSite {
  id: string
  name: string
  displayName: string | null
  webUrl: string | null
  /** Alias d'URL (dernier segment de /sites/<alias>) — sert de base au site cible */
  alias: string | null
  /** Trigrammes des agences desservies — plusieurs pour un site mutualisé */
  agencyTrigrammes: string[]
  /** Noms des agences desservies (pour relire l'export sans décoder un trigramme) */
  agencyNames: string[]
  /**
   * Raison documentée de l'absence d'agence (« Siège », « Antibes — hors
   * référentiel »…), ou null si le code est simplement inconnu de la table.
   */
  unmatchedReason: string | null
  /** Code Ximi extrait du nom du site (« Ximi-dijo » → « dijo »), null hors convention */
  ximiCode: string | null
  /** true = code documenté comme ne devant recevoir aucun groupe */
  nonAgency: boolean
  /** true si une migration existe déjà pour ce site (évite les doublons) */
  alreadyMigrated: boolean
}

export interface XimiSourceSitesResponse {
  sites: XimiSourceSite[]
  /** Nombre total de sites parcourus sur le tenant (avant filtrage) */
  scanned: number
}

/** Un site du tenant Ouihelp pouvant servir de cible */
export interface XimiTargetSite {
  id: string
  name: string
  webUrl: string
  /** true = déjà la cible d'une autre migration */
  alreadyUsed: boolean
}

export interface XimiTargetSitesResponse {
  sites: XimiTargetSite[]
}

export interface XimiPreparedGroup {
  /** Nom côté Ouihelp */
  name: string
  exists: boolean
}

/** Ce que l'application propose pour un site ONELA, à relire avant de lancer */
export interface XimiPreparation {
  /** Site Ouihelp identique, ou null s'il faut le chercher */
  match: { site: XimiTargetSite; reason: 'url' | 'title' } | null
  /** URL qu'aurait le site si on choisissait de le créer */
  newSiteUrl: string
  /** Groupes à autoriser sur le site */
  groups: XimiPreparedGroup[]
  /** plan = export DSI, agency = référentiel d'agences, source = lus sur le site ONELA */
  groupsOrigin: 'plan' | 'agency' | 'source' | 'none'
  /** Droits propres aux dossiers (plan Ximi uniquement) */
  folders: Array<{ type: 'clients' | 'intervenants'; principals: string[] }>
  /** Ce qui ne sera pas repris ou n'a pas pu être vérifié */
  warnings: string[]
}

/** Groupe (dynamique) du tenant Ouihelp candidat à l'attribution des droits */
export interface XimiTargetGroup {
  id: string
  displayName: string
  mail: string | null
  /** true = groupe à appartenance dynamique (membershipRule présente) */
  dynamic: boolean
}

export interface XimiTargetGroupsResponse {
  groups: XimiTargetGroup[]
}

/** Demande de création d'une migration de site (un site source = une ligne) */
export interface CreateXimiMigrationRequest {
  /** Site source (tenant ONELA) */
  sourceSiteUrl: string
  sourceSiteId: string
  sourceSiteName: string
  /**
   * Titre du site cible. Vide = même titre que la source.
   */
  targetSiteTitle?: string
  /**
   * Alias d'URL du site cible (→ https://<tenant>.sharepoint.com/sites/<alias>).
   * Vide = alias de la source.
   */
  targetSiteAlias?: string
  /**
   * Groupes dynamiques du tenant Ouihelp à qui donner accès au site (ex.
   * « ONELA - SG-DYN-AG-ARG »). Plusieurs pour un site mutualisé entre agences.
   * Absent = déduction depuis la table de correspondance ; liste vide = aucun.
   */
  dynamicGroupNames?: string[]
  /**
   * Site cible DÉJÀ existant : on ne crée rien, on résout cette URL.
   * Cas normal : le site identique retrouvé ou choisi par l'opérateur.
   */
  existingTargetSiteUrl?: string
  /** Libellé libre pour s'y retrouver dans la liste */
  label?: string
  /** Mode analyse : compte le contenu source sans rien créer ni transférer */
  analyzeOnly?: boolean
}

export interface XimiBulkCreateResponse {
  created: number
  /** Sites déjà suivis */
  skipped: string[]
  /** Cible à confirmer à la main (site trouvé par son titre, ou déjà utilisé) */
  toReview: string[]
}

/** Droits appliqués à un dossier régi par le plan. */
export interface XimiFolderPermission {
  type: 'clients' | 'intervenants'
  /** Nom réel du dossier sur le site, ou null s'il est absent de la source. */
  folderName: string | null
  status: XimiStepStatus
  /** Principaux effectivement autorisés, en noms côté Ouihelp. */
  applied: string[]
  /** Principaux non autorisés, avec la raison. */
  failures: string[]
}

export interface XimiMigrationRecord {
  id: string
  label: string | null
  // ── Source (ONELA) ────────────────────────────────────────────────────────
  sourceSiteUrl: string
  sourceSiteId: string
  sourceSiteName: string
  sourceDriveId: string | null
  sourceDriveName: string | null
  // ── Cible (Ouihelp) ───────────────────────────────────────────────────────
  targetSiteUrl: string | null
  targetSiteId: string | null
  targetSiteName: string | null
  targetSiteAlias: string | null
  targetDriveId: string | null
  /** Création du site cible */
  siteStatus: XimiStepStatus
  siteError: string | null
  // ── Droits ────────────────────────────────────────────────────────────────
  /** Groupes dynamiques à autoriser — plusieurs pour un site mutualisé */
  dynamicGroups: Array<{ name: string; id: string | null }>
  permissionStatus: XimiStepStatus
  permissionError: string | null
  /**
   * Compte rendu de l'application du plan de droits aux dossiers de la
   * bibliothèque (« Clients », « Intervenants »). Un dossier du plan absent du
   * site source ressort en `skipped`.
   */
  folderPermissions: XimiFolderPermission[]
  folderPermissionStatus: XimiStepStatus
  folderPermissionError: string | null
  // ── Transfert ─────────────────────────────────────────────────────────────
  status: XimiMigrationStatus
  analyzeOnly: boolean
  totalItems: number
  migratedItems: number
  updatedItems: number
  deletedItems: number
  movedItems: number
  failedItems: number
  skippedItems: number
  scannedItems: number
  totalBytes: number
  migratedBytes: number
  processedBytes: number
  /** true dès qu'un jeton delta est mémorisé : les passes suivantes sont des deltas */
  hasDeltaToken: boolean
  lastDeltaAt: string | null
  errorDetails: string | null
  startedAt: string | null
  finishedAt: string | null
  archived: boolean
  archivedAt: string | null
  initiatedBy: string
  createdAt: string
  updatedAt: string
}

export interface XimiMigrationHistoryResponse {
  migrations: XimiMigrationRecord[]
  total: number
}

/** Une ligne du tableau de mappage remis à Ximi */
export interface XimiMappingRow {
  migrationId: string
  agency: string
  sourceSiteName: string
  sourceSiteId: string
  sourceSiteUrl: string
  targetSiteName: string | null
  targetSiteId: string | null
  targetSiteUrl: string | null
  /** Groupes dynamiques autorisés, joints par « + » pour l'export */
  dynamicGroups: string
  permissionStatus: XimiStepStatus
  /** Droits des dossiers, résumés pour l'export : « Clients: OK ; … ». */
  folderPermissions: string
  folderPermissionStatus: XimiStepStatus
  status: XimiMigrationStatus
  filesMigrated: number
  lastSyncAt: string | null
}

export interface XimiMappingResponse {
  rows: XimiMappingRow[]
  generatedAt: string
}

/** Un item problématique (erreur ou ignoré) */
export interface XimiProblemItem {
  id: number
  spItemId: string
  name: string | null
  spPath: string | null
  isFolder: boolean
  sizeBytes: number | null
  errorDetails: string | null
  createdAt: string
}

export interface XimiMigrationErrorsResponse {
  errors: XimiProblemItem[]
  skipped: XimiProblemItem[]
}

/** Un item touché par la dernière passe */
export interface XimiChangedItem {
  id: number
  name: string | null
  spPath: string | null
  sizeBytes: number | null
  spLastModified: string | null
  syncedAt: string | null
}

export interface XimiMigrationChangesResponse {
  runStartedAt: string | null
  createdCount: number
  updatedCount: number
  movedCount: number
  deletedCount: number
  truncated: boolean
  created: XimiChangedItem[]
  updated: XimiChangedItem[]
  moved: XimiChangedItem[]
  deleted: XimiChangedItem[]
}
