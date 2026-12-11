// Logique pure du module « Listes de diffusion » (aucun appel réseau) :
// lecture des lignes Exchange / Graph, type d'alimentation d'une liste,
// rapprochement avec l'annuaire Google. Testée dans __tests__/distributionLists.test.ts.

import type {
  DistributionListFeed,
  DistributionListGoogleGroup,
  DistributionListMember,
  DistributionListSummary,
} from '@dsi-app/shared'

export function onelaDomain(): string {
  return (process.env['ONELA_MAILBOX_DOMAIN'] || 'onela.com').toLowerCase()
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

export const localPart = (address: string): string => address.split('@')[0]!.toLowerCase()
export const domainOf = (address: string): string => (address.split('@')[1] ?? '').toLowerCase()

/** « SMTP:a@b » / « smtp:a@b » → a@b ; autres préfixes (SIP, X500…) → null. */
export function smtpOf(proxy: string): string | null {
  const m = /^smtp:(.+@.+)$/i.exec(proxy.trim())
  return m ? m[1]!.toLowerCase() : null
}

/** Nom comparable : minuscules, sans accents, lettres et chiffres seulement. */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

// ── Listes Exchange ──────────────────────────────────────────────────────────

export interface OnelaList {
  id: string
  /** Objet Entra correspondant (null pour une liste dynamique : elle n'existe pas dans Graph) */
  entraId: string | null
  displayName: string
  primarySmtpAddress: string
  addresses: string[]
  onelaAddresses: string[]
  recipientType: string
  dynamic: boolean
  recipientFilter: string | null
  acceptsExternalSenders: boolean
  hiddenFromAddressLists: boolean
  managedBy: string[]
}

/** Ligne brute de Get-DistributionGroup / Get-DynamicDistributionGroup → liste typée. */
export function normalizeOnelaList(raw: Record<string, unknown>, dynamic: boolean): OnelaList | null {
  const id = str(raw['Guid']) ?? str(raw['ExchangeObjectId']) ?? str(raw['ExternalDirectoryObjectId']) ?? str(raw['Identity'])
  const primary = str(raw['PrimarySmtpAddress'])?.toLowerCase()
  if (!id || !primary) return null
  const addresses = [...new Set([primary, ...strList(raw['EmailAddresses']).map(smtpOf).filter((a): a is string => !!a)])]
  const domain = onelaDomain()
  let onelaAddresses = addresses.filter((a) => domainOf(a) === domain)
  // Après le renommage de la bascule, la liste n'a plus d'adresse @onela.com :
  // on retrouve celle qu'elle avait par sa partie locale.
  if (onelaAddresses.length === 0) onelaAddresses = [`${localPart(primary)}@${domain}`]
  // L'adresse principale d'abord
  onelaAddresses.sort((a, b) => (a === primary ? -1 : b === primary ? 1 : a.localeCompare(b)))
  return {
    id,
    entraId: dynamic ? null : str(raw['ExternalDirectoryObjectId']),
    displayName: str(raw['DisplayName']) ?? primary,
    primarySmtpAddress: primary,
    addresses,
    onelaAddresses,
    recipientType: str(raw['RecipientTypeDetails']) ?? (dynamic ? 'DynamicDistributionGroup' : 'MailUniversalDistributionGroup'),
    dynamic,
    recipientFilter: dynamic ? str(raw['RecipientFilter']) : null,
    // RequireSenderAuthenticationEnabled = true → seuls les expéditeurs internes
    acceptsExternalSenders: raw['RequireSenderAuthenticationEnabled'] === false,
    hiddenFromAddressLists: raw['HiddenFromAddressListsEnabled'] === true,
    managedBy: strList(raw['ManagedBy']),
  }
}

// ── Membres ──────────────────────────────────────────────────────────────────

export interface RawMember {
  displayName: string
  kind: DistributionListMember['kind']
  /** Adresse affichée (mail, sinon adresse principale) */
  email: string | null
  /** Toutes les adresses connues, pour retrouver le membre chez Google */
  candidates: string[]
}

/** Membre lu dans Graph (`/groups/{id}/members`). */
export function memberFromGraph(raw: Record<string, unknown>): RawMember {
  const type = str(raw['@odata.type']) ?? ''
  const kind: RawMember['kind'] = type.endsWith('.user')
    ? 'utilisateur'
    : type.endsWith('.group')
      ? 'groupe'
      : type.endsWith('.orgContact')
        ? 'contact'
        : 'autre'
  const mail = str(raw['mail'])?.toLowerCase() ?? null
  const proxies = strList(raw['proxyAddresses']).map(smtpOf).filter((a): a is string => !!a)
  const upn = str(raw['userPrincipalName'])?.toLowerCase() ?? null
  const candidates = [...new Set([mail, ...proxies, upn].filter((a): a is string => !!a && a.includes('@')))]
  return { displayName: str(raw['displayName']) ?? mail ?? upn ?? '(sans nom)', kind, email: mail ?? candidates[0] ?? null, candidates }
}

/** Membre lu dans Exchange (Get-DistributionGroupMember / Get-DynamicDistributionGroupMember). */
export function memberFromExchange(raw: Record<string, unknown>): RawMember {
  const type = str(raw['RecipientTypeDetails']) ?? str(raw['RecipientType']) ?? ''
  const kind: RawMember['kind'] = /Group|RoomList/i.test(type)
    ? 'groupe'
    : /Contact/i.test(type)
      ? 'contact'
      : /Mailbox|MailUser|User/i.test(type)
        ? 'utilisateur'
        : 'autre'
  const primary = str(raw['PrimarySmtpAddress'])?.toLowerCase() ?? null
  const ext = str(raw['ExternalEmailAddress'])?.replace(/^smtp:/i, '').toLowerCase() ?? null
  const proxies = strList(raw['EmailAddresses']).map(smtpOf).filter((a): a is string => !!a)
  const candidates = [...new Set([primary, ...proxies, ext].filter((a): a is string => !!a && a.includes('@')))]
  // Pour un contact, l'adresse utile est l'adresse externe
  const email = kind === 'contact' ? (ext ?? primary) : (primary ?? candidates[0] ?? null)
  return { displayName: str(raw['DisplayName']) ?? str(raw['Name']) ?? email ?? '(sans nom)', kind, email, candidates }
}

export function feedOf(
  list: Pick<OnelaList, 'dynamic'>,
  members: RawMember[] | null,
  hasDynamicGroup = false,
): DistributionListFeed {
  if (hasDynamicGroup) return 'groupe-dynamique'
  if (list.dynamic) return 'dynamique'
  if (!members) return 'inconnu'
  if (members.length === 0) return 'vide'
  const groups = members.filter((m) => m.kind === 'groupe').length
  if (groups === 0) return 'directs'
  return groups === members.length ? 'groupes' : 'mixte'
}

// ── Annuaire Google ──────────────────────────────────────────────────────────

export interface GoogleEntry {
  type: 'user' | 'group'
  /** Adresse principale */
  email: string
  name: string
  suspended: boolean
  group: DistributionListGoogleGroup | null
}

export interface GoogleIndex {
  /** Toute adresse (principale, alias, alias non modifiables) → objet */
  byAddress: Map<string, GoogleEntry>
  /** Partie locale de l'adresse principale d'un groupe → groupes */
  groupsByLocalPart: Map<string, GoogleEntry[]>
  /** Nom normalisé d'un groupe → groupes */
  groupsByName: Map<string, GoogleEntry[]>
  groups: GoogleEntry[]
}

export function buildGoogleIndex(
  users: Array<{ primaryEmail: string; name?: { fullName?: string }; aliases?: string[]; nonEditableAliases?: string[]; suspended?: boolean }>,
  groups: Array<{ email: string; name: string; aliases?: string[]; nonEditableAliases?: string[]; directMembersCount?: string }>,
): GoogleIndex {
  const index: GoogleIndex = { byAddress: new Map(), groupsByLocalPart: new Map(), groupsByName: new Map(), groups: [] }
  const push = (m: Map<string, GoogleEntry[]>, k: string, e: GoogleEntry) => {
    if (!k) return
    m.set(k, [...(m.get(k) ?? []), e])
  }
  for (const u of users) {
    const entry: GoogleEntry = {
      type: 'user',
      email: u.primaryEmail.toLowerCase(),
      name: u.name?.fullName ?? u.primaryEmail,
      suspended: u.suspended ?? false,
      group: null,
    }
    for (const a of [u.primaryEmail, ...(u.aliases ?? []), ...(u.nonEditableAliases ?? [])]) {
      index.byAddress.set(a.toLowerCase(), entry)
    }
  }
  for (const g of groups) {
    const aliases = [...(g.aliases ?? []), ...(g.nonEditableAliases ?? [])].map((a) => a.toLowerCase())
    const count = g.directMembersCount != null ? Number(g.directMembersCount) : null
    const entry: GoogleEntry = {
      type: 'group',
      email: g.email.toLowerCase(),
      name: g.name,
      suspended: false,
      group: { email: g.email.toLowerCase(), name: g.name, aliases, membersCount: Number.isFinite(count) ? count : null },
    }
    index.groups.push(entry)
    for (const a of [g.email.toLowerCase(), ...aliases]) index.byAddress.set(a, entry)
    push(index.groupsByLocalPart, localPart(g.email), entry)
    push(index.groupsByName, normalizeName(g.name), entry)
  }
  return index
}

/** Changement fait par l'app chez Google, pas encore visible dans la liste des groupes. */
export interface PendingGroupChange {
  email: string
  /** Nom si l'app a créé le groupe (absent de la liste tant que Google ne l'a pas propagé) */
  createdName: string | null
  aliases: string[]
  at: number
}

/**
 * `groups.list` de Google est cohérent à terme : un alias ou un groupe tout juste
 * créé peut manquer plusieurs minutes. On réapplique sur la liste lue les
 * changements faits par l'app, tant qu'ils sont récents.
 */
export function applyPendingChanges<G extends { email: string; name: string; aliases?: string[] }>(
  groups: G[],
  pending: PendingGroupChange[],
): Array<G | { email: string; name: string; aliases: string[] }> {
  const out: Array<G | { email: string; name: string; aliases: string[] }> = [...groups]
  for (const p of pending) {
    const i = out.findIndex((g) => g.email.toLowerCase() === p.email)
    if (i >= 0) {
      const g = out[i]!
      const have = new Set((g.aliases ?? []).map((a) => a.toLowerCase()))
      const missing = p.aliases.filter((a) => !have.has(a))
      if (missing.length) out[i] = { ...g, aliases: [...(g.aliases ?? []), ...missing] }
    } else if (p.createdName) {
      out.push({ email: p.email, name: p.createdName, aliases: [...p.aliases] })
    }
  }
  return out
}

/**
 * Rapprochement d'une liste ONELA avec un groupe Google. `target` = groupe Google
 * imposé (celui du groupe dynamique Ouihelp) : c'est lui qui doit porter les
 * adresses de la liste, quel que soit le groupe qui les porte aujourd'hui.
 */
export function matchList(list: OnelaList, index: GoogleIndex, target: GoogleEntry | null = null): DistributionListSummary['google'] {
  const conflicts: DistributionListSummary['google']['conflicts'] = []

  // 1. Groupe imposé, sinon un groupe qui porte déjà une adresse de la liste (ONELA ou autre)
  let carrier: GoogleEntry | null = target
  if (!carrier) {
    for (const a of [...list.onelaAddresses, ...list.addresses]) {
      const e = index.byAddress.get(a)
      if (e?.type === 'group') {
        carrier = e
        break
      }
    }
  }
  // Adresses ONELA prises par un autre objet que le groupe retenu : l'alias ne pourra pas être posé
  for (const a of list.onelaAddresses) {
    const e = index.byAddress.get(a)
    if (e && e !== carrier) conflicts.push({ address: a, usedBy: e.email, type: e.type })
  }
  if (carrier) {
    const carried = new Set([carrier.email, ...(carrier.group?.aliases ?? [])])
    const complete = list.onelaAddresses.every((a) => carried.has(a))
    return {
      status: complete ? 'migree' : 'sans-alias',
      group: carrier.group,
      matchedBy: target ? 'groupe-dynamique' : 'adresse',
      conflicts,
    }
  }

  // 2. Même partie locale (ex. compta@mig.onela.com pour compta@onela.com), puis même nom
  const byLocal = index.groupsByLocalPart.get(localPart(list.primarySmtpAddress)) ?? []
  if (byLocal.length > 0) return { status: 'sans-alias', group: byLocal[0]!.group, matchedBy: 'partie-locale', conflicts }
  const byName = index.groupsByName.get(normalizeName(list.displayName)) ?? []
  if (byName.length > 0) return { status: 'sans-alias', group: byName[0]!.group, matchedBy: 'nom', conflicts }

  return { status: 'absente', group: null, matchedBy: null, conflicts }
}

/** Correspondance Google d'un membre : premier objet qui porte l'une de ses adresses. */
export function resolveMember(member: RawMember, index: GoogleIndex): DistributionListMember['google'] {
  for (const a of member.candidates) {
    const e = index.byAddress.get(a)
    if (e) return { email: e.email, type: e.type }
  }
  return null
}

/** Domaines qui appartiennent à l'organisation (un contact sur ces domaines n'est pas « externe »). */
export function isInternalAddress(address: string, googleDomain: string): boolean {
  const d = domainOf(address)
  const own = [onelaDomain(), googleDomain.toLowerCase()]
  return own.some((o) => d === o || d.endsWith(`.${o}`))
}

export type MemberPlan =
  | { action: 'add'; email: string; external: boolean }
  | { action: 'skip'; email: string; reason: string }

/** Ce qu'il faut faire de chaque membre pour le recopier dans le groupe Google `groupEmail`. */
export function planMemberCopy(
  members: RawMember[],
  index: GoogleIndex,
  groupEmail: string,
  googleDomain: string,
): MemberPlan[] {
  const target = groupEmail.toLowerCase()
  const seen = new Set<string>()
  const out: MemberPlan[] = []
  for (const m of members) {
    const label = m.email ?? m.displayName
    const g = resolveMember(m, index)
    if (g) {
      const entry = index.byAddress.get(g.email)
      if (g.email === target) {
        out.push({ action: 'skip', email: label, reason: 'le groupe lui-même' })
      } else if (entry?.suspended) {
        out.push({ action: 'skip', email: label, reason: `compte Google ${g.email} suspendu` })
      } else if (!seen.has(g.email)) {
        seen.add(g.email)
        out.push({ action: 'add', email: g.email, external: false })
      }
      continue
    }
    // Contact externe : ajouté tel quel (membre externe du groupe)
    if (m.kind === 'contact' && m.email && !isInternalAddress(m.email, googleDomain)) {
      if (!seen.has(m.email)) {
        seen.add(m.email)
        out.push({ action: 'add', email: m.email, external: true })
      }
      continue
    }
    out.push({
      action: 'skip',
      email: label,
      reason: m.kind === 'groupe' ? 'groupe imbriqué sans équivalent Google (à migrer d’abord)' : 'introuvable chez Google',
    })
  }
  return out
}

// ── Groupes dynamiques ───────────────────────────────────────────────────────

/** Groupe Google issu de la synchro SCIM d'un groupe Ouihelp : par adresse, sinon par nom. */
export function googleGroupForOuihelp(
  ouihelp: { displayName: string; mail: string | null },
  index: GoogleIndex,
): { entry: GoogleEntry; matchedBy: 'adresse' | 'nom' } | null {
  if (ouihelp.mail) {
    const e = index.byAddress.get(ouihelp.mail.toLowerCase())
    if (e?.type === 'group') return { entry: e, matchedBy: 'adresse' }
  }
  const byName = index.groupsByName.get(normalizeName(ouihelp.displayName)) ?? []
  return byName.length === 1 ? { entry: byName[0]!, matchedBy: 'nom' } : null
}

/** Groupe Ouihelp par nom : exact (casse ignorée), sinon au nom normalisé (accents, espaces, « _ » et « - »). */
export function findByGroupName<T extends { displayName: string }>(groups: T[], name: string): T | null {
  const lower = name.toLowerCase()
  const exact = groups.find((g) => g.displayName.toLowerCase() === lower)
  if (exact) return exact
  const n = normalizeName(name)
  const approx = groups.filter((g) => normalizeName(g.displayName) === n)
  return approx.length === 1 ? approx[0]! : null
}

/** Écarts entre deux populations : un membre est « commun » s'il partage au moins une adresse. */
export function compareMembers(
  groupMembers: RawMember[],
  listMembers: RawMember[],
): { both: number; onlyInGroup: RawMember[]; onlyInList: RawMember[] } {
  const listAddrs = new Set(listMembers.flatMap((m) => m.candidates))
  const groupAddrs = new Set(groupMembers.flatMap((m) => m.candidates))
  const onlyInGroup = groupMembers.filter((m) => !m.candidates.some((a) => listAddrs.has(a)))
  // Les groupes imbriqués de la liste ne sont pas comparables à des utilisateurs : écartés
  const onlyInList = listMembers.filter((m) => m.kind !== 'groupe' && !m.candidates.some((a) => groupAddrs.has(a)))
  return { both: groupMembers.length - onlyInGroup.length, onlyInGroup, onlyInList }
}
