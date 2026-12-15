// Préparation d'une migration : retrouver le site Ouihelp équivalent et établir
// les groupes de sécurité à remettre, AVANT de lancer quoi que ce soit. Lecture
// seule sur les deux tenants : l'opérateur relit et corrige avant de valider.

import type { XimiPreparation, XimiPreparedGroup, XimiTargetSite } from '@dsi-app/shared'
import { mapLimit } from '../../lib/mapLimit'
import {
  SOURCE,
  TARGET,
  findGroupByExactName,
  findSiteByUrl,
  getDefaultDrive,
  getRootItemId,
  listAllSites,
  listChildFolders,
  listItemGrants,
  listSiteDrives,
  type ItemGrant,
  type SiteInfo,
} from './graphService'
import { normalizeAlias, siteHost, targetSiteUrlFor } from './sharepointAdminService'
import { agenciesOf, dynamicGroupNameFor } from './agencyMatch'
import { ximiCodeOf } from './ximiSiteMapping'
import {
  ONELA_TO_OUIHELP_UPN,
  XIMI_FOLDER_TYPES,
  folderPlanFor,
  isUserPrincipal,
  siteAgencyGroupsFor,
  targetGroupName,
} from './ximiPermissionPlan'
import { matchTargetSite, normalizeSiteUrl, siteAliasOf, type TargetMatch } from './targetMatch'

/** Au-delà, la comparaison des droits dossier par dossier serait trop lente pour un écran. */
const MAX_FOLDERS_CHECKED = 40

// L'énumération du tenant pagine et prend plusieurs secondes : on la garde
// quelques minutes pour que la recherche reste fluide.
const TARGET_SITES_TTL_MS = 5 * 60_000
let targetSitesCache: { at: number; sites: SiteInfo[] } | null = null

async function allTargetSites(): Promise<SiteInfo[]> {
  if (targetSitesCache && Date.now() - targetSitesCache.at < TARGET_SITES_TTL_MS) {
    return targetSitesCache.sites
  }
  const sites = await listAllSites(TARGET)
  targetSitesCache = { at: Date.now(), sites }
  return sites
}

/** Site Ouihelp désigné par son URL, ou null. Refuse une URL d'un autre tenant. */
export async function findTargetSiteByUrl(url: string): Promise<SiteInfo | null> {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return null
  }
  if (parsed.origin.toLowerCase() !== siteHost().toLowerCase()) return null
  if (!/^\/(sites|teams)\/[^/]+/i.test(parsed.pathname)) return null
  return findSiteByUrl(parsed.href, TARGET)
}

function toTargetSite(s: SiteInfo, usedUrls: Set<string>): XimiTargetSite {
  return {
    id: s.id,
    name: s.displayName ?? s.name,
    webUrl: s.webUrl ?? '',
    alreadyUsed: usedUrls.has(normalizeSiteUrl(s.webUrl ?? '')),
  }
}

/**
 * Recherche d'un site Ouihelp par nom ou URL. Une URL collée est résolue
 * directement : l'index de recherche de Graph ignore les sites créés récemment.
 */
export async function searchTargetSites(
  query: string,
  usedUrls: Set<string>,
): Promise<XimiTargetSite[]> {
  const q = query.trim()
  if (/^https?:\/\//i.test(q)) {
    const site = await findTargetSiteByUrl(q)
    return site ? [toTargetSite(site, usedUrls)] : []
  }
  const needle = q.toLowerCase()
  return (await allTargetSites())
    .filter(
      (s) =>
        (s.displayName ?? s.name).toLowerCase().includes(needle) ||
        (s.webUrl ?? '').toLowerCase().includes(needle),
    )
    .slice(0, 50)
    .map((s) => toTargetSite(s, usedUrls))
}

/**
 * Groupes du SITE, en noms Ouihelp, quand ils sont connus sans lire la source :
 * export des droits d'abord, référentiel d'agences ensuite.
 */
export function knownSiteGroupNames(sourceName: string, sourceUrl: string): string[] {
  const alias = siteAliasOf(sourceUrl)
  const fromPlan = siteAgencyGroupsFor(ximiCodeOf(sourceName, alias)).map(targetGroupName)
  return fromPlan.length > 0
    ? fromPlan
    : agenciesOf(sourceName, alias).map((a) => dynamicGroupNameFor(a.trigramme))
}

/**
 * Site Ouihelp équivalent à un site ONELA. L'URL est testée en direct avant
 * l'énumération : un site créé récemment n'est pas encore dans l'index.
 */
export async function findEquivalentSite(source: {
  name: string
  webUrl: string
}): Promise<TargetMatch<SiteInfo> | null> {
  const alias = normalizeAlias(siteAliasOf(source.webUrl) ?? source.name)
  const direct = alias ? await findTargetSiteByUrl(targetSiteUrlFor(alias)) : null
  return direct
    ? { site: direct, reason: 'url' }
    : matchTargetSite(source, await allTargetSites())
}

const canWrite = (g: ItemGrant) => g.roles.some((r) => r === 'write' || r === 'owner')
const signature = (grants: ItemGrant[]) =>
  grants
    .map((g) => `${g.kind}:${g.name}:${[...g.roles].sort().join(',')}`)
    .sort()
    .join('|')

/**
 * Lit les groupes posés sur la bibliothèque source d'un site SANS plan de droits.
 *
 * Simple proposition, relue à l'écran : Graph ne donne pas les membres d'un
 * groupe SharePoint (« Membres de … »), et c'est souvent là que se trouvent les
 * groupes de sécurité. Ce qui n'a pas pu être lu ou repris ressort en
 * avertissement, jamais en silence.
 */
async function readSourceGroups(
  driveId: string,
): Promise<{ names: string[]; warnings: string[] }> {
  const rootId = await getRootItemId(driveId, SOURCE)
  const grants = await listItemGrants(driveId, rootId, SOURCE)
  const warnings: string[] = []

  const groups = grants.filter((g) => g.kind === 'group')
  const names = [...new Set(groups.filter(canWrite).map((g) => targetGroupName(g.name)))]

  const list = (g: ItemGrant[]) => [...new Set(g.map((x) => x.name))].join(', ')
  const readOnly = groups.filter((g) => !canWrite(g))
  if (readOnly.length > 0) {
    warnings.push(
      `Groupes en lecture seule sur ONELA, non proposés car l'accès donné ici est en modification : ${list(readOnly)}.`,
    )
  }
  const siteGroups = grants.filter((g) => g.kind === 'siteGroup')
  if (siteGroups.length > 0) {
    warnings.push(
      `Le contenu des groupes SharePoint du site n'est pas lisible par l'application : ${list(siteGroups)}. Vérifie sur ONELA quels groupes de sécurité ils contiennent et ajoute-les.`,
    )
  }
  const users = grants.filter((g) => g.kind === 'user')
  if (users.length > 0) {
    warnings.push(`Comptes ayant un accès direct, non repris : ${list(users)}.`)
  }

  const folders = await listChildFolders(driveId, rootId, SOURCE)
  const rootSignature = signature(grants)
  const restricted = (
    await mapLimit(folders.slice(0, MAX_FOLDERS_CHECKED), 5, async (f) =>
      signature(await listItemGrants(driveId, f.id, SOURCE)) === rootSignature ? null : f.name,
    )
  ).filter((n): n is string => n !== null)
  if (restricted.length > 0) {
    warnings.push(
      `Dossiers avec des droits particuliers sur ONELA, non reproduits : ${restricted.join(', ')}. Ils seront visibles par tous les membres du site Ouihelp.`,
    )
  }
  if (folders.length > MAX_FOLDERS_CHECKED) {
    warnings.push(
      `Droits particuliers vérifiés sur les ${MAX_FOLDERS_CHECKED} premiers dossiers seulement (${folders.length} au total).`,
    )
  }
  return { names, warnings }
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

export async function prepareMigration(
  source: { id: string; name: string; webUrl: string },
  usedUrls: Set<string>,
): Promise<XimiPreparation> {
  const warnings: string[] = []
  const alias = siteAliasOf(source.webUrl)
  const newSiteAlias = normalizeAlias(alias ?? source.name)

  // 1) Site équivalent
  const match = await findEquivalentSite(source)

  // 2) Droits
  const code = ximiCodeOf(source.name, alias)
  const plan = folderPlanFor(code)
  let names = knownSiteGroupNames(source.name, source.webUrl)
  let origin: XimiPreparation['groupsOrigin'] = plan ? 'plan' : names.length > 0 ? 'agency' : 'none'
  try {
    const drive = await getDefaultDrive(source.id, SOURCE)
    const others = (await listSiteDrives(source.id, SOURCE)).filter((d) => d.id !== drive.id)
    if (others.length > 0) {
      warnings.push(
        `Seule la bibliothèque « ${drive.name} » est transférée. Non reprises : ${others.map((d) => d.name).join(', ')}.`,
      )
    }
    if (!plan) {
      const read = await readSourceGroups(drive.id)
      warnings.push(...read.warnings)
      if (origin === 'none' && read.names.length > 0) {
        names = read.names
        origin = 'source'
      }
    }
  } catch (err) {
    warnings.push(`Lecture des droits du site ONELA incomplète : ${messageOf(err)}`)
  }

  const folders = plan
    ? XIMI_FOLDER_TYPES.map((type) => ({
        type,
        principals: plan[type].map((p) =>
          isUserPrincipal(p) ? (ONELA_TO_OUIHELP_UPN[p.toLowerCase()] ?? p) : targetGroupName(p),
        ),
      }))
    : []

  // 3) Les groupes existent-ils côté Ouihelp ? Mieux vaut l'apprendre ici
  // qu'après le lancement.
  const folderGroups = folders.flatMap((f) => f.principals).filter((p) => !isUserPrincipal(p))
  const checked = await mapLimit([...new Set([...names, ...folderGroups])], 5, async (name) => ({
    name,
    exists: !!(await findGroupByExactName(name)),
  }))
  const exists = new Map(checked.map((g) => [g.name, g.exists]))
  const missing = [...new Set(folderGroups)].filter((n) => !exists.get(n))
  if (missing.length > 0) {
    warnings.push(`Groupes des dossiers introuvables sur Ouihelp : ${missing.join(', ')}.`)
  }

  return {
    match: match ? { site: toTargetSite(match.site, usedUrls), reason: match.reason } : null,
    newSiteUrl: targetSiteUrlFor(newSiteAlias),
    groups: names.map((name): XimiPreparedGroup => ({ name, exists: exists.get(name) ?? false })),
    groupsOrigin: origin,
    folders,
    warnings,
  }
}
