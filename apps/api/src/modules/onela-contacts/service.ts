// Service annuaire ONELA : parsing CSV + push dans les contacts Google (People API)
import { getGoogleAccessTokenForUser, resolveGooglePrimaryEmail } from '../../integrations/google/directory'
import { fetchWithTimeout } from '../../lib/httpClient'
import { DL_DYNAMIC_GROUPS } from '../distribution-lists/dynamicGroups'

const CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts'
const ONELA_GROUP_NAME = 'ONELA'
const DISTRIBUTION_LISTS_GROUP_NAME = 'Listes de diffusion ONELA'

export interface ParsedContact {
  givenName: string | null
  familyName: string | null
  organization: string | null
  title: string | null
  email: string
  phone: string | null
}

// ── Parsing CSV ───────────────────────────────────────────────────────────────

// Comptes purement techniques / de test à exclure de l'annuaire poussé aux users.
// (décision opérateur juin 2026 : on ne veut que de vrais contacts utiles)
const EXCLUDE_LOCALPARTS = new Set([
  'noreply', 'smtp-goanywhere', 'smtp-vm1', 'dwh_onela', 'automate_mft',
  'topdesk-noreply', 'site_onelacom', 'imprimante', 'otest', 'pmartin2',
  'jdupaquier',
])
const EXCLUDE_TITLE_PATTERNS = ['compte de test', 'compte de service']

function shouldExclude(localPart: string, title: string | null): boolean {
  if (EXCLUDE_LOCALPARTS.has(localPart.toLowerCase())) return true
  const t = (title ?? '').toLowerCase()
  return EXCLUDE_TITLE_PATTERNS.some((p) => t.includes(p))
}

// Normalise un téléphone FR ("01 41 53 09 29") → format international ("+33141530929").
function normalizePhone(raw: string | undefined): string | null {
  if (!raw) return null
  const digits = raw.replace(/[^\d+]/g, '')
  if (!digits) return null
  if (digits.startsWith('+')) return digits
  // Numéro national à 10 chiffres commençant par 0 → +33 + reste
  if (/^0\d{9}$/.test(digits)) return `+33${digits.slice(1)}`
  return digits
}

/**
 * Parse le CSV ONELA (séparateur `;`). Colonnes attendues (par position) :
 * Given Name ; Family Name ; Organization Name ; Organization Title ; E-mail ; Phone
 * Tolère la coquille d'en-tête "Organization TitleTitle".
 * Exclut les comptes techniques et dédoublonne par email.
 */
export function parseOnelaCsv(csv: string): { contacts: ParsedContact[]; excluded: number; malformed: number } {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (lines.length === 0) return { contacts: [], excluded: 0, malformed: 0 }

  // Détecter et sauter la ligne d'en-tête (contient "e-mail" ou "given name")
  const first = lines[0]!.toLowerCase()
  const startIdx = first.includes('e-mail') || first.includes('given name') ? 1 : 0

  const byEmail = new Map<string, ParsedContact>()
  let excluded = 0
  let malformed = 0

  for (let i = startIdx; i < lines.length; i++) {
    const cols = lines[i]!.split(';')
    const email = (cols[4] ?? '').trim()
    if (!email.includes('@')) { malformed++; continue }

    const localPart = email.split('@')[0] ?? ''
    const title = (cols[3] ?? '').trim() || null

    if (shouldExclude(localPart, title)) { excluded++; continue }

    const contact: ParsedContact = {
      givenName: (cols[0] ?? '').trim() || null,
      familyName: (cols[1] ?? '').trim() || null,
      organization: (cols[2] ?? '').trim() || 'ONELA',
      title,
      email: email.toLowerCase(),
      phone: normalizePhone(cols[5]),
    }
    // Dédoublonnage par email (dernière occurrence gagne)
    byEmail.set(contact.email, contact)
  }

  return { contacts: [...byEmail.values()], excluded, malformed }
}

// ── Push People API ───────────────────────────────────────────────────────────

interface GooglePerson {
  resourceName?: string
  emailAddresses?: Array<{ value?: string }>
}

/** Récupère (ou crée) un groupe de contacts (libellé) dans le compte du user. */
async function ensureGroup(token: string, groupName: string): Promise<string> {
  // Lister les groupes existants
  const listRes = await fetchWithTimeout(
    'https://people.googleapis.com/v1/contactGroups?pageSize=200',
    { headers: { Authorization: `Bearer ${token}` } }
  )
  if (listRes.ok) {
    const data = (await listRes.json()) as { contactGroups?: Array<{ resourceName: string; name: string; formattedName?: string }> }
    const existing = data.contactGroups?.find(
      (g) => g.name === groupName || g.formattedName === groupName
    )
    if (existing) return existing.resourceName
  }

  // Créer le groupe
  const createRes = await fetchWithTimeout(
    'https://people.googleapis.com/v1/contactGroups',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contactGroup: { name: groupName } }),
    }
  )
  if (!createRes.ok) {
    throw new Error(`Création groupe « ${groupName} » échouée (${createRes.status}): ${(await createRes.text()).slice(0, 300)}`)
  }
  const created = (await createRes.json()) as { resourceName: string }
  return created.resourceName
}

/** Liste tous les emails déjà présents dans les contacts du user (pour idempotence). */
async function listExistingEmails(userEmail: string, token: string): Promise<Set<string>> {
  const emails = new Set<string>()
  let pageToken: string | undefined
  do {
    const url = new URL('https://people.googleapis.com/v1/people/me/connections')
    url.searchParams.set('personFields', 'emailAddresses')
    url.searchParams.set('pageSize', '1000')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const res = await fetchWithTimeout(url.toString(), { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) {
      // En cas d'échec de listing, on retourne ce qu'on a (le push créera peut-être des doublons,
      // mais mieux vaut ça que de tout bloquer). Log pour diagnostic.
      console.warn(`[onela-contacts] list connections ${res.status} pour ${userEmail}`)
      break
    }
    const data = (await res.json()) as { connections?: GooglePerson[]; nextPageToken?: string }
    for (const p of data.connections ?? []) {
      for (const e of p.emailAddresses ?? []) {
        if (e.value) emails.add(e.value.toLowerCase())
      }
    }
    pageToken = data.nextPageToken
  } while (pageToken)
  return emails
}

function buildPerson(c: ParsedContact, groupResourceName: string) {
  const person: Record<string, unknown> = {
    emailAddresses: [{ value: c.email }],
    memberships: [{ contactGroupMembership: { contactGroupResourceName: groupResourceName } }],
  }
  if (c.givenName || c.familyName) {
    person['names'] = [{ givenName: c.givenName ?? undefined, familyName: c.familyName ?? undefined }]
  }
  if (c.phone) person['phoneNumbers'] = [{ value: c.phone }]
  if (c.organization || c.title) {
    person['organizations'] = [{ name: c.organization ?? undefined, title: c.title ?? undefined }]
  }
  return person
}

/**
 * Pousse une liste de contacts dans les contacts Google du user (impersonation).
 * - Crée/récupère le groupe (libellé) `groupName` (défaut "ONELA")
 * - Skippe les contacts dont l'email existe déjà chez le user (idempotent)
 * - Crée le reste par batch de 200 (people:batchCreateContacts)
 */
export async function pushContactsToUser(
  userEmail: string,
  contacts: ParsedContact[],
  onProgress?: (created: number, total: number) => Promise<void>,
  groupName: string = ONELA_GROUP_NAME
): Promise<{ created: number; skipped: number; total: number; errors: number }> {
  // Résoudre l'adresse principale actuelle (cf. bascule onela.com) avant toute
  // impersonation : l'adresse stockée peut être l'ancienne @mig.onela.com.
  const account = await resolveGooglePrimaryEmail(userEmail)
  const token = await getGoogleAccessTokenForUser(account, CONTACTS_SCOPE)
  const groupResourceName = await ensureGroup(token, groupName)
  const existing = await listExistingEmails(account, token)

  // Ne pas se pousser soi-même, et skipper ceux déjà présents
  const toCreate = contacts.filter((c) => c.email !== account.toLowerCase() && !existing.has(c.email))
  const skipped = contacts.length - toCreate.length

  let created = 0
  let errors = 0
  const BATCH = 200

  for (let i = 0; i < toCreate.length; i += BATCH) {
    const slice = toCreate.slice(i, i + BATCH)
    // Token rafraîchi par chunk au cas où le push dure longtemps
    const chunkToken = await getGoogleAccessTokenForUser(account, CONTACTS_SCOPE)
    const body = {
      contacts: slice.map((c) => ({ contactPerson: buildPerson(c, groupResourceName) })),
      readMask: 'names,emailAddresses',
    }
    const res = await fetchWithTimeout(
      'https://people.googleapis.com/v1/people:batchCreateContacts',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${chunkToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    )
    if (res.ok) {
      created += slice.length
    } else {
      errors += slice.length
      console.warn(`[onela-contacts] batchCreate ${res.status} pour ${account}: ${(await res.text()).slice(0, 200)}`)
    }
    if (onProgress) await onProgress(created, toCreate.length)
    // Petite tempo pour ne pas saturer People API
    if (i + BATCH < toCreate.length) await new Promise((r) => setTimeout(r, 500))
  }

  return { created, skipped, total: contacts.length, errors }
}

// ── Listes de diffusion ONELA → contacts Google ──────────────────────────────

// Ajustements manuels de la liste de contacts poussée (demande opérateur, 14/12/2026),
// appliqués uniquement ici (la table DL_DYNAMIC_GROUPS reste la vérité pour l'alias
// et le rapprochement du module distribution-lists) :
//  - certaines listes ont une adresse « mémorisable » différente de l'alias historique ;
//  - certaines listes ne doivent pas apparaître comme contact.
const DL_CONTACT_EMAIL_OVERRIDES: Record<string, string> = {
  'service-dsi@onela.com': 'dsi@onela.com',
}
const DL_CONTACT_EXCLUDE = new Set<string>(['siege@onela.com'])

/**
 * Construit les contacts à partir de la table figée des listes de diffusion
 * (`DL_DYNAMIC_GROUPS`) : nom affiché = nom de la liste sans le « . » de tête,
 * email = l'adresse @onela.com (l'alias posé sur le groupe Google). Applique les
 * overrides/exclusions ci-dessus, puis dédoublonne par email.
 */
export function getDistributionListContacts(): ParsedContact[] {
  const byEmail = new Map<string, ParsedContact>()
  for (const g of DL_DYNAMIC_GROUPS) {
    const raw = g.listEmail.trim().toLowerCase()
    if (!raw.includes('@')) continue
    if (DL_CONTACT_EXCLUDE.has(raw)) continue
    const email = DL_CONTACT_EMAIL_OVERRIDES[raw] ?? raw
    byEmail.set(email, {
      givenName: g.listName.replace(/^\.+/, '').trim() || email,
      familyName: null,
      organization: 'ONELA',
      title: 'Liste de diffusion',
      email,
      phone: null,
    })
  }
  return [...byEmail.values()]
}

/**
 * Pousse les listes de diffusion ONELA dans les contacts Google du user, sous le
 * libellé dédié « Listes de diffusion ONELA » (séparé de l'annuaire « ONELA »).
 */
export async function pushDistributionListsToUser(
  userEmail: string
): Promise<{ created: number; skipped: number; total: number; errors: number }> {
  return pushContactsToUser(userEmail, getDistributionListContacts(), undefined, DISTRIBUTION_LISTS_GROUP_NAME)
}

// ── Suppression (undo du push) ──────────────────────────────────────────────

const RETRYABLE_STATUS = new Set([403, 429, 502, 503])
const CONTACTS_MAX_RETRIES = 4

/** fetch avec retry/backoff sur les erreurs transitoires People API. */
async function peopleFetchWithRetry(url: string, init: RequestInit, label: string): Promise<Response> {
  for (let attempt = 0; attempt < CONTACTS_MAX_RETRIES; attempt++) {
    const res = await fetchWithTimeout(url, init)
    if (res.ok || !RETRYABLE_STATUS.has(res.status) || attempt === CONTACTS_MAX_RETRIES - 1) {
      return res
    }
    const backoff = Math.min(1000 * Math.pow(2, attempt + 1), 16000)
    console.warn(`[onela-contacts] ${res.status} on ${label} (attempt ${attempt + 1}/${CONTACTS_MAX_RETRIES}), retry in ${backoff}ms`)
    await new Promise((r) => setTimeout(r, backoff))
  }
  // inatteignable (la boucle retourne toujours au dernier essai), mais TS exige un retour
  return fetchWithTimeout(url, init)
}

/** Trouve le groupe "ONELA" existant (sans le créer). */
async function findOnelaGroup(token: string): Promise<string | null> {
  const res = await peopleFetchWithRetry(
    'https://people.googleapis.com/v1/contactGroups?pageSize=200',
    { headers: { Authorization: `Bearer ${token}` } },
    'listGroups'
  )
  if (!res.ok) return null
  const data = (await res.json()) as { contactGroups?: Array<{ resourceName: string; name: string; formattedName?: string }> }
  const existing = data.contactGroups?.find(
    (g) => g.name === ONELA_GROUP_NAME || g.formattedName === ONELA_GROUP_NAME
  )
  return existing?.resourceName ?? null
}

/**
 * Liste les connexions (contacts) du user avec leur resourceName + emails.
 * Pagine sur people/me/connections. Inclut `metadata` pour filtrer les
 * contacts (type CONTACT) et exclure les profils de l'annuaire du domaine.
 */
async function listConnections(
  userEmail: string
): Promise<Array<{ resourceName: string; emails: string[] }>> {
  const out: Array<{ resourceName: string; emails: string[] }> = []
  let pageToken: string | undefined
  do {
    const token = await getGoogleAccessTokenForUser(userEmail, CONTACTS_SCOPE)
    const url = new URL('https://people.googleapis.com/v1/people/me/connections')
    url.searchParams.set('personFields', 'emailAddresses,metadata')
    url.searchParams.set('pageSize', '1000')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const res = await peopleFetchWithRetry(url.toString(), { headers: { Authorization: `Bearer ${token}` } }, 'listConnections')
    if (!res.ok) {
      console.warn(`[onela-contacts] listConnections ${res.status} pour ${userEmail}`)
      break
    }
    const data = (await res.json()) as {
      connections?: Array<{
        resourceName?: string
        emailAddresses?: Array<{ value?: string }>
        metadata?: { sources?: Array<{ type?: string }> }
      }>
      nextPageToken?: string
    }
    for (const p of data.connections ?? []) {
      if (!p.resourceName) continue
      // Ne garder que les vrais contacts (source CONTACT), pas les profils de domaine.
      const isContact = (p.metadata?.sources ?? []).some((s) => s.type === 'CONTACT')
      if (!isContact) continue
      const emails = (p.emailAddresses ?? []).map((e) => (e.value ?? '').toLowerCase()).filter(Boolean)
      out.push({ resourceName: p.resourceName, emails })
    }
    pageToken = data.nextPageToken
  } while (pageToken)
  return out
}

/**
 * Retire du compte Google du user les contacts de l'annuaire ONELA.
 *
 * Deux sources de ciblage, réunies (dédoublonnées par resourceName) :
 *  1. les membres du groupe « ONELA » (s'il existe encore) ;
 *  2. tout contact dont un email figure dans l'annuaire ONELA (`directoryEmails`).
 *
 * Le point 2 est essentiel : il permet de rattraper les contacts déjà
 * « orphelins » (libellé supprimé lors d'un passage précédent mais contacts
 * restés), et ne dépend pas de l'énumération des membres du groupe.
 *
 * Puis suppression par lots de 500 (people:batchDeleteContacts), et
 * suppression du groupe « ONELA » s'il reste.
 *
 * Idempotent : aucun contact correspondant + pas de groupe ⇒ no-op.
 * ⚠️ Irréversible côté Google (pas de corbeille pour les suppressions par API).
 */
export async function removeContactsFromUser(
  userEmail: string,
  directoryEmails: Set<string>
): Promise<{ deleted: number; errors: number; matched: number; groupDeleted: boolean; hadGroup: boolean }> {
  // L'adresse stockée en base peut être l'ancienne (@mig.onela.com) : Google ne
  // la reconnaît plus depuis la bascule de domaine. On résout l'adresse
  // principale actuelle avant toute impersonation DwD.
  const account = await resolveGooglePrimaryEmail(userEmail)
  const token = await getGoogleAccessTokenForUser(account, CONTACTS_SCOPE)
  const groupResourceName = await findOnelaGroup(token)

  // Collecte des resourceNames à supprimer (dédoublonnés).
  const toDelete = new Set<string>()

  // (1) Membres du groupe ONELA, si présent.
  if (groupResourceName) {
    const groupRes = await peopleFetchWithRetry(
      `https://people.googleapis.com/v1/${groupResourceName}?maxMembers=25000`,
      { headers: { Authorization: `Bearer ${token}` } },
      'getGroupMembers'
    )
    if (groupRes.ok) {
      const g = (await groupRes.json()) as { memberResourceNames?: string[] }
      for (const rn of g.memberResourceNames ?? []) toDelete.add(rn)
    } else {
      console.warn(`[onela-contacts] getGroupMembers ${groupRes.status} pour ${account}`)
    }
  }

  // (2) Contacts dont un email figure dans l'annuaire ONELA.
  if (directoryEmails.size > 0) {
    const self = account.toLowerCase()
    const connections = await listConnections(account)
    for (const conn of connections) {
      if (conn.emails.some((e) => e !== self && directoryEmails.has(e))) {
        toDelete.add(conn.resourceName)
      }
    }
  }

  const resourceNames = [...toDelete]
  const matched = resourceNames.length

  let deleted = 0
  let errors = 0
  const BATCH = 500

  for (let i = 0; i < resourceNames.length; i += BATCH) {
    const slice = resourceNames.slice(i, i + BATCH)
    const chunkToken = await getGoogleAccessTokenForUser(account, CONTACTS_SCOPE)
    const res = await peopleFetchWithRetry(
      'https://people.googleapis.com/v1/people:batchDeleteContacts',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${chunkToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ resourceNames: slice }),
      },
      'batchDelete'
    )
    if (res.ok) {
      deleted += slice.length
    } else {
      errors += slice.length
      console.warn(`[onela-contacts] batchDelete ${res.status} pour ${account}: ${(await res.text()).slice(0, 200)}`)
    }
    if (i + BATCH < resourceNames.length) await new Promise((r) => setTimeout(r, 500))
  }

  // Supprimer le groupe (libellé) s'il reste — deleteContacts=false par défaut,
  // les contacts ont déjà été supprimés explicitement ci-dessus.
  let groupDeleted = false
  if (groupResourceName) {
    const delToken = await getGoogleAccessTokenForUser(account, CONTACTS_SCOPE)
    const delRes = await peopleFetchWithRetry(
      `https://people.googleapis.com/v1/${groupResourceName}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${delToken}` } },
      'deleteGroup'
    )
    if (delRes.ok) {
      groupDeleted = true
    } else {
      console.warn(`[onela-contacts] deleteGroup ${delRes.status} pour ${account}`)
    }
  }

  return { deleted, errors, matched, groupDeleted, hadGroup: !!groupResourceName }
}
