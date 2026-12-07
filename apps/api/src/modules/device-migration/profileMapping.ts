import { eq, or } from 'drizzle-orm'
import type { DeviceAgentProfile, MigrationProfileMapping } from '@dsi-app/shared'
import { db } from '../../db/index'
import { getMsToken, ouihelpCreds } from '../../integrations/microsoft/auth'
import { migrations } from '../migration/schema'
import { onelaUpnCandidates } from './onelaUpn'

/**
 * Bascule en place : quel profil Windows est conservé, et quel compte Ouihelp en hérite.
 *
 * Décision DSI (16/10/2026) : **par défaut un seul profil est transféré, celui du dernier
 * utilisateur connecté** ; tous les autres profils ONELA du poste sont supprimés par l'agent
 * (clé ProfileList et dossier de C:\Users). Un poste d'agence accumule des profils d'anciens
 * salariés et d'intervenants, dont les comptes ONELA disparaissent de toute façon le 31/12.
 *
 * 10/11/2026 : la DSI peut conserver d'autres profils (remplaçant d'un salarié absent : le
 * titulaire retrouve son profil à son retour). Chacun est transféré à son propre compte
 * Ouihelp ; le profil principal donne l'utilisateur principal Intune.
 *
 * 03/12/2026 : plus de choix automatique, la DSI coche elle-même les profils conservés. Le
 * dernier connecté n'est plus que signalé (`suggested`) : le retenir d'office laissait un
 * profil local sans UPN en profil principal, en erreur, à côté du bon profil choisi.
 *
 * Le transfert (Win32_UserProfile.ChangeOwner, côté agent) demande le SID du compte Ouihelp.
 * Pour un compte Entra, c'est l'attribut `securityIdentifier` (S-1-12-1-…), lisible par Graph
 * avec les droits applicatifs : contrairement au script d'origine, l'utilisateur n'a pas à se
 * connecter à Ouihelp pendant la bascule.
 *
 * Correspondance ONELA → Ouihelp du profil conservé, dans l'ordre :
 *  1. table `migrations` (création des comptes Ouihelp) : onela_upn / onela_email → goh_upn ;
 *  2. compte Ouihelp dont une adresse (mail ou proxyAddresses) est l'UPN ONELA ;
 *  (1 et 2 essaient aussi l'adresse @onela.com d'un compte renommé en @onelaservices.onmicrosoft.com)
 *  3. saisie de la DSI à la programmation (prioritaire si fournie).
 */

const GRAPH = 'https://graph.microsoft.com/v1.0'
// Comptes techniques (support, admin, comptes de service) : ils se connectent pour dépanner ou
// faire tourner un outil, leur profil n'est pas celui d'un utilisateur du poste. Ils ne sont donc
// jamais retenus comme profil conservé — mais la DSI peut toujours en désigner un à la main.
const TECHNICAL_ACCOUNT = /^(admin|adm[._-]|administrat|support|svc[._-]?)/i

interface OuihelpUser {
  id: string
  userPrincipalName: string
  securityIdentifier: string | null
  accountEnabled: boolean
  userType: string | null
}

const SELECT = '$select=id,userPrincipalName,securityIdentifier,accountEnabled,userType'

async function graphGet<T>(
  token: string,
  url: string
): Promise<{ status: number; body: T | null }> {
  const res = await fetch(`${GRAPH}${url}`, {
    headers: { Authorization: `Bearer ${token}`, ConsistencyLevel: 'eventual' },
  })
  if (!res.ok) return { status: res.status, body: null }
  return { status: res.status, body: (await res.json()) as T }
}

async function ouihelpUserByUpn(token: string, upn: string): Promise<OuihelpUser | null> {
  const r = await graphGet<OuihelpUser>(token, `/users/${encodeURIComponent(upn)}?${SELECT}`)
  if (r.status === 404) return null
  if (r.status !== 200) throw new Error(`Lecture du compte Ouihelp ${upn} : HTTP ${r.status}`)
  return r.body
}

async function ouihelpUserByAddress(token: string, address: string): Promise<OuihelpUser | null> {
  const a = address.replace(/'/g, "''")
  const filter = `mail eq '${a}' or proxyAddresses/any(p:p eq 'smtp:${a}')`
  const r = await graphGet<{ value: OuihelpUser[] }>(
    token,
    `/users?$filter=${encodeURIComponent(filter)}&$count=true&${SELECT}`
  )
  if (r.status !== 200) return null
  const hits = r.body?.value ?? []
  return hits.length === 1 ? hits[0]! : null
}

/**
 * Le compte a-t-il un plan de service Intune actif (INTUNE_A, inclus dans EMS E3 / E5 et
 * Microsoft 365 E3 / Business Premium) ? null = lecture impossible (on ne bloque pas).
 */
async function hasIntuneLicense(token: string, userId: string): Promise<boolean | null> {
  const r = await graphGet<{
    value: Array<{ servicePlans: Array<{ servicePlanName: string; provisioningStatus: string }> }>
  }>(token, `/users/${userId}/licenseDetails?$select=servicePlans`)
  if (r.status !== 200 || !r.body) return null
  return r.body.value.some((l) =>
    l.servicePlans.some(
      (p) => p.servicePlanName.startsWith('INTUNE_A') && p.provisioningStatus !== 'Disabled'
    )
  )
}

/** UPN Ouihelp connu par la création des comptes (table migrations). */
async function upnFromAccountMigrations(onelaUpn: string): Promise<string | null> {
  const rows = await db
    .select({ gohUpn: migrations.gohUpn })
    .from(migrations)
    .where(or(eq(migrations.onelaUpn, onelaUpn), eq(migrations.onelaEmail, onelaUpn)))
  return rows.find((r) => r.gohUpn)?.gohUpn?.toLowerCase() ?? null
}

/**
 * Profils ONELA du poste : comptes AD / Entra. Les profils de comptes LOCAUX (compte de secours,
 * administrateur local, comptes de service installés sur le poste) ne sont jamais touchés : ils
 * continuent de fonctionner après la bascule.
 */
export function onelaProfiles(profiles: DeviceAgentProfile[]): DeviceAgentProfile[] {
  return profiles.filter((p) => p.kind === 'ad' || p.kind === 'entra')
}

/** Profils qui peuvent être LE profil conservé : ceux d'un utilisateur, pas d'un compte technique. */
export function candidateProfiles(profiles: DeviceAgentProfile[]): DeviceAgentProfile[] {
  return onelaProfiles(profiles).filter((p) => {
    const account = p.upn ?? p.account ?? ''
    const local = account.split('\\').pop()!.split('@')[0]!
    return !!account && !TECHNICAL_ACCOUNT.test(local)
  })
}

function logonTime(p: DeviceAgentProfile): number {
  const at = p.lastLogonTime ?? p.lastUseTime
  const t = at ? new Date(at).getTime() : NaN
  return Number.isNaN(t) ? 0 : t
}

/**
 * Profil conservé : celui choisi par la DSI s'il est encore là, sinon le dernier connecté
 * (chargement du profil Windows, à défaut `LastUseTime`). Les comptes techniques (support,
 * admin) ne sont jamais retenus automatiquement : ils se connectent pour dépanner.
 */
export function pickMainProfile(
  profiles: DeviceAgentProfile[],
  wantedSid?: string | null
): DeviceAgentProfile | null {
  const candidates = candidateProfiles(profiles)
  if (wantedSid) {
    const wanted = onelaProfiles(profiles).find((p) => p.sid === wantedSid)
    if (wanted) return wanted
  }
  return [...candidates].sort((a, b) => logonTime(b) - logonTime(a))[0] ?? null
}

/**
 * Devenir de chaque profil ONELA du poste : ceux que la DSI a choisis (`mainSid`, le profil
 * principal, et `extraSids`) sont conservés et transférés, les autres sont supprimés. Sans
 * `mainSid`, le premier de `extraSids` est le principal. Aucun choix = aucun profil conservé.
 * `targets` (saisie DSI) : SID → compte Ouihelp d'un profil conservé.
 */
export async function resolveProfileMap(
  profiles: DeviceAgentProfile[],
  targets: Record<string, string | null> = {},
  mainSid?: string | null,
  extraSids: string[] = []
): Promise<MigrationProfileMapping[]> {
  const present = new Set(onelaProfiles(profiles).map((p) => p.sid))
  const chosen = [mainSid, ...extraSids].filter((x): x is string => !!x && present.has(x))
  const primarySid = chosen[0] ?? null
  const kept = new Set(chosen)
  // Simple indication pour la DSI : le dernier utilisateur connecté (hors comptes techniques)
  const suggestedSid = pickMainProfile(profiles)?.sid ?? null
  const c = ouihelpCreds()
  const token = await getMsToken(c.tid, c.cid, c.sec)
  const out: MigrationProfileMapping[] = []
  for (const p of onelaProfiles(profiles)) {
    const base: MigrationProfileMapping = {
      oldSid: p.sid,
      oldAccount: p.account,
      oldUpn: p.upn ?? null,
      localDataMb: p.localDataMb,
      lastLogonAt: p.lastLogonTime ?? p.lastUseTime,
      action: kept.has(p.sid) ? 'migrate' : 'delete',
      primary: p.sid === primarySid,
      suggested: p.sid === suggestedSid,
      newUpn: null,
      newSid: null,
      newSam: null,
      source: null,
      error: null,
    }
    // Profil supprimé : aucun compte Ouihelp à chercher
    if (base.action === 'delete') {
      out.push(base)
      continue
    }
    try {
      let user: OuihelpUser | null = null
      let source: MigrationProfileMapping['source'] = null
      const wantedTarget = targets[p.sid]
      if (wantedTarget) {
        const wanted = wantedTarget.trim().toLowerCase()
        user = await ouihelpUserByUpn(token, wanted)
        source = 'manual'
        if (!user) throw new Error(`Compte Ouihelp ${wanted} introuvable`)
      } else if (p.upn) {
        // Après le retrait d'onela.com, un compte ONELA est en @onelaservices.onmicrosoft.com :
        // on cherche aussi sous son ancienne adresse @onela.com (voir onelaUpn.ts)
        const candidates = onelaUpnCandidates(p.upn)
        for (const upn of candidates) {
          const fromMig = await upnFromAccountMigrations(upn)
          if (!fromMig) continue
          user = await ouihelpUserByUpn(token, fromMig)
          source = 'migration'
          if (user) break
        }
        for (const upn of candidates) {
          if (user) break
          user = await ouihelpUserByAddress(token, upn)
          source = 'mail'
        }
        if (!user) throw new Error('Aucun compte Ouihelp correspondant : saisir le compte')
      } else {
        throw new Error('UPN ONELA inconnu pour ce profil : saisir le compte Ouihelp')
      }
      if (!user.accountEnabled)
        throw new Error(`Compte Ouihelp ${user.userPrincipalName} désactivé`)
      // Un invité (#EXT#) porte souvent la même adresse que le compte ONELA : c'est l'ONELA
      // invité chez Ouihelp, pas le compte de la personne. Transférer le profil vers son SID
      // donnerait un profil que le compte Ouihelp réel n'ouvrirait jamais.
      if (user.userType === 'Guest' || /#EXT#/i.test(user.userPrincipalName))
        throw new Error(
          `${user.userPrincipalName} est un compte invité : saisir le compte Ouihelp de la personne`
        )
      // Sans licence Intune, le poste s'inscrit (jeton en bloc du PPKG) mais l'utilisateur ne
      // reçoit ni ses stratégies ni ses applications, et ne peut pas en être l'utilisateur principal
      const licensed = await hasIntuneLicense(token, user.id)
      if (licensed === false) {
        out.push({
          ...base,
          error: `${user.userPrincipalName} n'a pas de licence Intune (EMS E3 / Microsoft 365) : l'attribuer avant la bascule`,
          missingLicenseUpn: user.userPrincipalName.toLowerCase(),
        })
        continue
      }
      if (!user.securityIdentifier?.startsWith('S-1-12-1-'))
        throw new Error(`SID du compte Ouihelp ${user.userPrincipalName} illisible`)
      out.push({
        ...base,
        newUpn: user.userPrincipalName.toLowerCase(),
        newSid: user.securityIdentifier,
        newSam: user.userPrincipalName.split('@')[0]!.slice(0, 20),
        source,
      })
    } catch (err) {
      out.push({ ...base, error: err instanceof Error ? err.message : String(err) })
    }
  }
  // Deux profils vers le même compte Ouihelp : le second écraserait le premier (même SID)
  const seen = new Map<string, string>()
  for (const m of out) {
    if (m.action !== 'migrate' || !m.newSid || m.error) continue
    const other = seen.get(m.newSid)
    if (other) m.error = `${m.newUpn} reprend déjà le profil ${other} : choisir un autre compte`
    else seen.set(m.newSid, m.oldUpn ?? m.oldAccount ?? m.oldSid)
  }
  // Le profil principal, puis les autres profils conservés, puis les profils supprimés, chaque
  // groupe du plus récent au plus ancien
  const rank = (m: MigrationProfileMapping) => (m.primary ? 0 : m.action === 'migrate' ? 1 : 2)
  return out.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      new Date(b.lastLogonAt ?? 0).getTime() - new Date(a.lastLogonAt ?? 0).getTime()
  )
}

/** Profil principal d'une bascule : marqué, ou le 1er conservé (bascules plus anciennes). */
export function primaryProfile(
  map: MigrationProfileMapping[]
): MigrationProfileMapping | undefined {
  return map.find((m) => m.primary) ?? map.find((m) => m.action === 'migrate')
}

export function parseProfileMap(raw: string | null): MigrationProfileMapping[] {
  if (!raw) return []
  try {
    return JSON.parse(raw) as MigrationProfileMapping[]
  } catch {
    return []
  }
}
