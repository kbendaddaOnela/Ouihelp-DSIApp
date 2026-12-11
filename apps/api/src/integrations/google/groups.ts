// Google Groups (Admin SDK Directory + Groups Settings), partagé par les modules
// « Migration Shared Mailbox » et « Listes de diffusion ».
//
// Scopes DwD requis (Google Admin Console, service account) :
//   - https://www.googleapis.com/auth/admin.directory.group      (groupes, alias, membres)
//   - https://www.googleapis.com/auth/admin.directory.user       (annuaire des utilisateurs)
//   - https://www.googleapis.com/auth/apps.groups.settings       (qui peut écrire, membres externes)

import { fetchWithTimeout } from '../../lib/httpClient'
import { getGoogleAccessTokenForUser, googleUserExists } from './directory'

const DIRECTORY = 'https://admin.googleapis.com/admin/directory/v1'
const SCOPE_DIRECTORY_GROUP = 'https://www.googleapis.com/auth/admin.directory.group'
const SCOPE_DIRECTORY_USER = 'https://www.googleapis.com/auth/admin.directory.user'
const SCOPE_GROUPS_SETTINGS = 'https://www.googleapis.com/auth/apps.groups.settings'

function adminEmail(): string {
  const e = process.env['GOOGLE_ADMIN_EMAIL']
  if (!e) throw new Error('GOOGLE_ADMIN_EMAIL manquant')
  return e
}

function groupToken(): Promise<string> {
  return getGoogleAccessTokenForUser(adminEmail(), SCOPE_DIRECTORY_GROUP)
}

export interface DirectoryGroup {
  id: string
  email: string
  name: string
  description?: string
  aliases?: string[]
  /** Adresses portées automatiquement (domaines alias de la console Google) */
  nonEditableAliases?: string[]
  directMembersCount?: string
}

/** Récupère un groupe par email. Renvoie null si absent (404).
 *  Cas particulier : 403 "Not Authorized" sur l'Admin Directory API arrive
 *  typiquement quand l'adresse existe comme USER (pas comme groupe). On vérifie
 *  ce cas et renvoie une erreur explicite au lieu d'un 403 cryptique. */
export async function getGoogleGroup(email: string): Promise<DirectoryGroup | null> {
  const token = await groupToken()
  const res = await fetchWithTimeout(`${DIRECTORY}/groups/${encodeURIComponent(email)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (res.status === 404) return null
  if (res.status === 403) {
    // Diagnostic : l'adresse pointe-t-elle vers un user Workspace ?
    let userConflict = false
    try {
      userConflict = await googleUserExists(email)
    } catch {
      // Ignorer si la lookup user échoue aussi
    }
    if (userConflict) {
      throw new Error(
        `L'adresse ${email} existe déjà comme USER Google Workspace, pas comme groupe. ` +
          `Solutions : (A) renommer le user dans Admin Console → Users, (B) supprimer ce user, ` +
          `ou (C) choisir une autre adresse de groupe (ex. ${email.replace('@', '-team@')}).`,
      )
    }
    const err = await res.text()
    throw new Error(
      `Google get group error (403, accès refusé) sur ${email}: ${err.slice(0, 300)}\n` +
        `Causes possibles : domaine non vérifié dans Workspace, OU restreinte, ou conflit avec un alias.`,
    )
  }
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Google get group error (${res.status}): ${err}`)
  }
  return res.json() as Promise<DirectoryGroup>
}

/** Crée un groupe Google Workspace. Retourne le groupe (id inclus). */
export async function createGoogleGroup(params: {
  email: string
  name: string
  description?: string
}): Promise<DirectoryGroup> {
  const token = await groupToken()
  const res = await fetchWithTimeout(`${DIRECTORY}/groups`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: params.email,
      name: params.name,
      description: params.description ?? 'Migré depuis Exchange (boîte partagée ONELA)',
    }),
  })
  if (!res.ok) {
    const err = await res.text()
    const errBody = err.toLowerCase()
    // Détection des cas typiques
    if (res.status === 409 || errBody.includes('duplicate') || errBody.includes('entity already exists')) {
      throw new Error(
        `L'adresse ${params.email} est déjà utilisée dans Google Workspace ` +
          `(probablement comme alias d'un autre groupe/user, ou un user en période de suppression).\n` +
          `Vérifie Admin Console → Users → "Deleted users" pour ${params.email} ` +
          `(grâce ~20 jours), et Admin Console → Groups → cherche cette adresse comme alias.\n` +
          `Réponse Google : ${err.slice(0, 400)}`,
      )
    }
    if (res.status === 403) {
      throw new Error(
        `Création refusée par Google (403) pour ${params.email}. ` +
          `Causes typiques : domaine non vérifié dans Workspace, ou l'admin impersonné ` +
          `(GOOGLE_ADMIN_EMAIL) n'a pas les droits sur cette adresse / OU.\n` +
          `Réponse Google : ${err.slice(0, 400)}`,
      )
    }
    throw new Error(`Google create group error (${res.status}): ${err}`)
  }
  return res.json() as Promise<DirectoryGroup>
}

/** Crée le groupe s'il n'existe pas. Idempotent.
 *  Si le GET échoue (403 typiquement quand l'adresse est en conflit avec
 *  un alias ou un user en deletion-grace), on tente quand même la création :
 *  le POST renverra un message Google plus précis sur la vraie cause. */
export async function ensureGoogleGroup(params: {
  email: string
  name: string
  description?: string
}): Promise<DirectoryGroup> {
  try {
    const existing = await getGoogleGroup(params.email)
    if (existing) return existing
  } catch (err) {
    // Si on a détecté un conflit user explicite, propager l'erreur claire
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('USER Google Workspace')) throw err
    console.warn(
      `[ensure-group] GET a échoué pour ${params.email}, tentative de création quand même :`,
      msg.slice(0, 200),
    )
  }
  return createGoogleGroup(params)
}

/** Ajoute un alias au groupe. Idempotent (409 = déjà présent). */
export async function addGroupAlias(groupEmail: string, alias: string): Promise<{ added: boolean }> {
  const token = await groupToken()
  const res = await fetchWithTimeout(`${DIRECTORY}/groups/${encodeURIComponent(groupEmail)}/aliases`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias }),
  })
  if (res.status === 409) return { added: false }
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Add group alias error (${res.status}): ${err}`)
  }
  return { added: true }
}

// ── Membres ──────────────────────────────────────────────────────────────────

export interface GroupMember {
  id: string
  email: string
  role: 'OWNER' | 'MANAGER' | 'MEMBER'
  type: 'USER' | 'GROUP' | 'EXTERNAL' | 'CUSTOMER'
  status: string
  delivery_settings?: 'ALL_MAIL' | 'DAILY' | 'DIGEST' | 'NONE' | 'DISABLED'
}

export async function listGroupMembers(groupEmail: string): Promise<GroupMember[]> {
  const token = await groupToken()
  const members: GroupMember[] = []
  let pageToken: string | undefined
  do {
    const url = new URL(`${DIRECTORY}/groups/${encodeURIComponent(groupEmail)}/members`)
    url.searchParams.set('maxResults', '200')
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    const res = await fetchWithTimeout(url.toString(), { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) {
      const err = await res.text()
      throw new Error(`List members error (${res.status}): ${err}`)
    }
    const data = (await res.json()) as { members?: GroupMember[]; nextPageToken?: string }
    if (data.members) members.push(...data.members)
    pageToken = data.nextPageToken
  } while (pageToken)
  return members
}

/** Ajoute un membre (utilisateur, groupe ou adresse externe). Idempotent (409 = déjà membre). */
export async function addGroupMember(groupEmail: string, memberEmail: string): Promise<{ added: boolean }> {
  const token = await groupToken()
  const res = await fetchWithTimeout(`${DIRECTORY}/groups/${encodeURIComponent(groupEmail)}/members`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: memberEmail, role: 'MEMBER' }),
  })
  if (res.status === 409) return { added: false }
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Ajout de ${memberEmail} refusé (${res.status}) : ${err.slice(0, 300)}`)
  }
  return { added: true }
}

// ── Annuaire complet (rapprochements en mémoire) ─────────────────────────────

async function listDirectory<T>(scope: string, url: string, key: string): Promise<T[]> {
  const token = await getGoogleAccessTokenForUser(adminEmail(), scope)
  const out: T[] = []
  let pageToken: string | undefined
  do {
    const u = new URL(url)
    if (pageToken) u.searchParams.set('pageToken', pageToken)
    const res = await fetchWithTimeout(u.toString(), { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 60_000 })
    if (!res.ok) throw new Error(`Google ${key} (${res.status}) : ${(await res.text()).slice(0, 300)}`)
    const data = (await res.json()) as Record<string, unknown> & { nextPageToken?: string }
    out.push(...((data[key] as T[] | undefined) ?? []))
    pageToken = data.nextPageToken
  } while (pageToken)
  return out
}

/** Tous les groupes du domaine Google, avec leurs alias. */
export function listAllGoogleGroups(): Promise<DirectoryGroup[]> {
  return listDirectory<DirectoryGroup>(
    SCOPE_DIRECTORY_GROUP,
    `${DIRECTORY}/groups?customer=my_customer&maxResults=200` +
      `&fields=nextPageToken,groups(id,email,name,description,aliases,nonEditableAliases,directMembersCount)`,
    'groups',
  )
}

export interface DirectoryUserLite {
  primaryEmail: string
  name?: { fullName?: string }
  aliases?: string[]
  nonEditableAliases?: string[]
  suspended?: boolean
}

/** Tous les utilisateurs Google (adresse, nom, alias) — pour résoudre des adresses sans un appel par adresse. */
export function listAllGoogleUsers(): Promise<DirectoryUserLite[]> {
  return listDirectory<DirectoryUserLite>(
    SCOPE_DIRECTORY_USER,
    `${DIRECTORY}/users?customer=my_customer&maxResults=500` +
      `&fields=nextPageToken,users(primaryEmail,name/fullName,aliases,nonEditableAliases,suspended)`,
    'users',
  )
}

// ── Groups Settings ──────────────────────────────────────────────────────────

export interface GroupSettings {
  whoCanPostMessage?:
    | 'NONE_CAN_POST'
    | 'ALL_MANAGERS_CAN_POST'
    | 'ALL_OWNERS_CAN_POST'
    | 'ALL_MEMBERS_CAN_POST'
    | 'ALL_IN_DOMAIN_CAN_POST'
    | 'ANYONE_CAN_POST'
  allowExternalMembers?: 'true' | 'false'
  messageModerationLevel?: 'MODERATE_ALL_MESSAGES' | 'MODERATE_NON_MEMBERS' | 'MODERATE_NEW_MEMBERS' | 'MODERATE_NONE'
  isArchived?: 'true' | 'false'
  enableCollaborativeInbox?: 'true' | 'false'
  whoCanModerateContent?: 'NONE' | 'OWNERS_ONLY' | 'OWNERS_AND_MANAGERS' | 'ALL_MEMBERS'
  whoCanModerateMembers?: 'NONE' | 'OWNERS_ONLY' | 'OWNERS_AND_MANAGERS' | 'ALL_MEMBERS'
  whoCanAssignTopics?: 'NONE' | 'OWNERS_ONLY' | 'OWNERS_AND_MANAGERS' | 'MANAGERS_ONLY' | 'ALL_MEMBERS'
  whoCanTakeTopics?: 'NONE' | 'OWNERS_ONLY' | 'OWNERS_AND_MANAGERS' | 'MANAGERS_ONLY' | 'ALL_MEMBERS'
  whoCanMarkNoResponseNeeded?: 'NONE' | 'OWNERS_ONLY' | 'OWNERS_AND_MANAGERS' | 'MANAGERS_ONLY' | 'ALL_MEMBERS'
  includeInGlobalAddressList?: 'true' | 'false'
  whoCanViewMembership?: 'ALL_IN_DOMAIN_CAN_VIEW' | 'ALL_MEMBERS_CAN_VIEW' | 'ALL_MANAGERS_CAN_VIEW' | 'ALL_OWNERS_CAN_VIEW'
}

export async function getGroupSettings(groupEmail: string): Promise<GroupSettings> {
  const token = await getGoogleAccessTokenForUser(adminEmail(), SCOPE_GROUPS_SETTINGS)
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/groups/v1/groups/${encodeURIComponent(groupEmail)}?alt=json`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Group settings get error (${res.status}): ${err}`)
  }
  return res.json() as Promise<GroupSettings>
}

export async function updateGroupSettings(groupEmail: string, patch: Partial<GroupSettings>): Promise<GroupSettings> {
  const token = await getGoogleAccessTokenForUser(adminEmail(), SCOPE_GROUPS_SETTINGS)
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/groups/v1/groups/${encodeURIComponent(groupEmail)}?alt=json`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  )
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Group settings update error (${res.status}): ${err}`)
  }
  return res.json() as Promise<GroupSettings>
}
