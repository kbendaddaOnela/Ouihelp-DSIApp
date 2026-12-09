// Calcul du plan de la bascule onela.com, objet par objet. Fonctions pures (aucun appel réseau),
// testées dans __tests__/domainCutoverPlan.test.ts.
//
// Règle : chaque objet ONELA quitte onela.com en gardant la partie locale de son adresse
// principale (AREGOUFFRE@onela.com → aregouffre@onelaservices.onmicrosoft.com) ; TOUTES ses
// adresses @onela.com, alias compris, sont retirées, ainsi que ses adresses SIP @onela.com (Skype /
// Teams : Microsoft refuse de retirer un domaine encore porté par une adresse SIP). Les autres
// adresses (onela.fr, X500, SPO…) sont conservées telles quelles.

export interface CutoverContext {
  domain: string
  initialDomain: string
  /** Domaine cible des MailUsers de routage vers Google (mig.onela.com) */
  routingDomain: string
  /**
   * Simulation alors que la synchro Entra Connect est encore active : les objets synchronisés
   * sont montrés tels qu'ils seront traités après leur conversion en objets cloud, au lieu
   * d'être ignorés.
   */
  previewSynced: boolean
}

export function isOnDomain(address: string | null | undefined, domain: string): boolean {
  if (!address) return false
  const at = address.lastIndexOf('@')
  return at > 0 && address.slice(at + 1).toLowerCase() === domain.toLowerCase()
}

/** Même partie locale, en minuscules, sur le domaine initial du tenant. */
export function newAddressFor(address: string, initialDomain: string): string {
  const local = address.slice(0, address.lastIndexOf('@')).toLowerCase()
  return `${local}@${initialDomain.toLowerCase()}`
}

const smtpOf = (proxy: string): string | null => {
  const m = /^smtp:(.+)$/i.exec(proxy)
  return m ? m[1]!.trim() : null
}

const sipOf = (proxy: string): string | null => {
  const m = /^sip:(.+)$/i.exec(proxy)
  return m ? m[1]!.trim() : null
}

// ── Destinataires Exchange ───────────────────────────────────────────────────

export interface ExoRecipient {
  /** Identité stable pour les cmdlets (ExchangeObjectId / Guid) : l'adresse va changer */
  id: string
  /** Id de l'objet Entra correspondant (MailUser, boîte…) */
  entraId: string | null
  displayName: string
  primarySmtpAddress: string
  type: string
  emailAddresses: string[]
  isDirSynced: boolean
  externalEmailAddress: string | null
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** Ligne brute de Get-Recipient (API REST Exchange) → destinataire typé. */
export function normalizeRecipient(raw: Record<string, unknown>): ExoRecipient | null {
  const id = str(raw['ExchangeObjectId']) ?? str(raw['Guid']) ?? str(raw['ExternalDirectoryObjectId']) ?? str(raw['Identity'])
  const primary = str(raw['PrimarySmtpAddress'])
  if (!id || !primary) return null
  const addrs = Array.isArray(raw['EmailAddresses']) ? (raw['EmailAddresses'] as unknown[]).filter((a): a is string => typeof a === 'string') : []
  // ExternalEmailAddress arrive préfixé « SMTP: » sur les MailUsers
  const ext = str(raw['ExternalEmailAddress'])
  return {
    id,
    entraId: str(raw['ExternalDirectoryObjectId']),
    displayName: str(raw['DisplayName']) ?? primary,
    primarySmtpAddress: primary,
    type: str(raw['RecipientTypeDetails']) ?? 'Unknown',
    emailAddresses: addrs,
    isDirSynced: raw['IsDirSynced'] === true,
    externalEmailAddress: ext ? ext.replace(/^smtp:/i, '') : null,
  }
}

export function domainAddressesOf(r: Pick<ExoRecipient, 'emailAddresses'>, domain: string): string[] {
  return r.emailAddresses.map(smtpOf).filter((a): a is string => !!a && isOnDomain(a, domain))
}

/** Adresses SIP (Skype / Teams) sur le domaine, préfixe « SIP: » compris. */
export function domainSipAddressesOf(r: Pick<ExoRecipient, 'emailAddresses'>, domain: string): string[] {
  return r.emailAddresses.filter((p) => isOnDomain(sipOf(p), domain))
}

export type PlannedStatus = 'planned' | 'skipped' | 'manual'

export interface PlannedChange {
  status: PlannedStatus
  action: string
  before: string | null
  after: string | null
  detail: string | null
  /** Cmdlet Exchange ou appel Graph à exécuter (absent si rien à exécuter) */
  exec?:
    | { kind: 'exchange'; cmdlet: string; params: Record<string, unknown> }
    | { kind: 'graph-patch'; path: string; body: unknown }
    | { kind: 'graph-delete'; path: string }
}

const SET_CMDLET: Record<string, { cmdlet: string; extra?: Record<string, unknown> }> = {
  UserMailbox: { cmdlet: 'Set-Mailbox' },
  SharedMailbox: { cmdlet: 'Set-Mailbox' },
  RoomMailbox: { cmdlet: 'Set-Mailbox' },
  EquipmentMailbox: { cmdlet: 'Set-Mailbox' },
  SchedulingMailbox: { cmdlet: 'Set-Mailbox' },
  MailUser: { cmdlet: 'Set-MailUser' },
  GuestMailUser: { cmdlet: 'Set-MailUser' },
  MailUniversalDistributionGroup: { cmdlet: 'Set-DistributionGroup', extra: { BypassSecurityGroupManagerCheck: true } },
  MailUniversalSecurityGroup: { cmdlet: 'Set-DistributionGroup', extra: { BypassSecurityGroupManagerCheck: true } },
  MailNonUniversalGroup: { cmdlet: 'Set-DistributionGroup', extra: { BypassSecurityGroupManagerCheck: true } },
  RoomList: { cmdlet: 'Set-DistributionGroup', extra: { BypassSecurityGroupManagerCheck: true } },
  DynamicDistributionGroup: { cmdlet: 'Set-DynamicDistributionGroup' },
  GroupMailbox: { cmdlet: 'Set-UnifiedGroup' },
  MailContact: { cmdlet: 'Set-MailContact' },
}

/**
 * Plan d'un destinataire Exchange. `takenAddresses` : toutes les adresses SMTP du tenant
 * (minuscules) → id du destinataire qui la porte, pour détecter les conflits.
 * Renvoie null si l'objet ne porte aucune adresse du domaine.
 */
export function planRecipient(
  r: ExoRecipient,
  ctx: CutoverContext,
  takenAddresses: Map<string, string>
): PlannedChange | null {
  const onDomain = domainAddressesOf(r, ctx.domain)
  const sipOnDomain = domainSipAddressesOf(r, ctx.domain)
  const primaryOnDomain = isOnDomain(r.primarySmtpAddress, ctx.domain)
  if (onDomain.length === 0 && sipOnDomain.length === 0 && !primaryOnDomain) return null

  const syncNote = r.isDirSynced ? 'synchronisé depuis l’AD pour l’instant' : null
  if (r.isDirSynced && !ctx.previewSynced) {
    return { status: 'skipped', action: 'ignoré', before: r.primarySmtpAddress, after: null, detail: 'objet synchronisé depuis l’AD' }
  }

  // MailUser de routage vers Google (créé par la DSI App) : inutile une fois le MX sur Google.
  if (
    (r.type === 'MailUser' || r.type === 'GuestMailUser') &&
    r.externalEmailAddress &&
    isOnDomain(r.externalEmailAddress, ctx.routingDomain)
  ) {
    return {
      status: 'planned',
      action: 'suppression du MailUser de routage',
      before: r.primarySmtpAddress,
      after: null,
      detail: [`redirigeait vers ${r.externalEmailAddress}`, syncNote].filter(Boolean).join(' · '),
      exec: { kind: 'exchange', cmdlet: 'Remove-MailUser', params: { Identity: r.id, Confirm: false } },
    }
  }

  const target = SET_CMDLET[r.type]
  if (!target) {
    return { status: 'manual', action: 'à traiter à la main', before: [...onDomain, ...sipOnDomain].join(' '), after: null, detail: `type ${r.type} non pris en charge` }
  }
  if (r.type === 'MailContact' && primaryOnDomain) {
    return { status: 'manual', action: 'à traiter à la main', before: r.primarySmtpAddress, after: null, detail: 'contact dont l’adresse principale est sur le domaine' }
  }

  let newPrimary = r.primarySmtpAddress
  if (primaryOnDomain) {
    const wanted = newAddressFor(r.primarySmtpAddress, ctx.initialDomain)
    // L'objet porte souvent déjà cette adresse (AREGOUFFRE@…onmicrosoft.com) : on la promeut
    // telle quelle plutôt que d'en ajouter une seconde qui ne diffère que par la casse.
    const existing = r.emailAddresses.map(smtpOf).find((a) => a && a.toLowerCase() === wanted)
    newPrimary = existing ?? wanted
    const owner = takenAddresses.get(wanted)
    if (owner && owner !== r.id) {
      return { status: 'manual', action: 'conflit d’adresse', before: r.primarySmtpAddress, after: wanted, detail: 'adresse déjà portée par un autre objet' }
    }
  }

  // Liste complète : nouvelle principale, puis tout ce qui n'est ni sur le domaine ni la
  // nouvelle principale (les autres types de proxy sont repris tels quels).
  const kept = r.emailAddresses.filter((p) => {
    if (isOnDomain(sipOf(p), ctx.domain)) return false
    const a = smtpOf(p)
    if (!a) return true
    return !isOnDomain(a, ctx.domain) && a.toLowerCase() !== newPrimary.toLowerCase()
  })
  const newList = [`SMTP:${newPrimary}`, ...kept]

  return {
    status: 'planned',
    action: primaryOnDomain
      ? 'nouvelle adresse principale, adresses du domaine retirées'
      : onDomain.length > 0
        ? 'adresses du domaine retirées'
        : 'adresses SIP du domaine retirées',
    before: [
      r.primarySmtpAddress,
      ...onDomain.filter((a) => a.toLowerCase() !== r.primarySmtpAddress.toLowerCase()),
      ...sipOnDomain,
    ].join(' '),
    after: newPrimary,
    detail: syncNote,
    exec: { kind: 'exchange', cmdlet: target.cmdlet, params: { Identity: r.id, EmailAddresses: newList, ...target.extra } },
  }
}

// ── Comptes Entra ────────────────────────────────────────────────────────────

export interface EntraUser {
  id: string
  displayName: string | null
  userPrincipalName: string
  onPremisesSyncEnabled: boolean | null
}

/**
 * Plan du renommage d'UPN. `takenUpns` : UPN du tenant (minuscules) → id. `routingIds` : comptes
 * Entra des MailUsers de routage, supprimés à l'étape Exchange (inutile de les renommer).
 */
export function planUser(
  u: EntraUser,
  ctx: CutoverContext,
  takenUpns: Map<string, string>,
  routingIds: Set<string>
): PlannedChange | null {
  if (!isOnDomain(u.userPrincipalName, ctx.domain)) return null
  if (routingIds.has(u.id)) {
    return { status: 'skipped', action: 'ignoré', before: u.userPrincipalName, after: null, detail: 'MailUser de routage, supprimé à l’étape Exchange' }
  }
  if (u.onPremisesSyncEnabled && !ctx.previewSynced) {
    return { status: 'skipped', action: 'ignoré', before: u.userPrincipalName, after: null, detail: 'compte synchronisé depuis l’AD' }
  }
  const next = newAddressFor(u.userPrincipalName, ctx.initialDomain)
  const owner = takenUpns.get(next)
  if (owner && owner !== u.id) {
    return { status: 'manual', action: 'conflit d’UPN', before: u.userPrincipalName, after: next, detail: 'UPN déjà pris par un autre compte' }
  }
  return {
    status: 'planned',
    action: 'UPN',
    before: u.userPrincipalName,
    after: next,
    detail: u.onPremisesSyncEnabled ? 'synchronisé depuis l’AD pour l’instant' : null,
    exec: { kind: 'graph-patch', path: `/users/${u.id}`, body: { userPrincipalName: next } },
  }
}
