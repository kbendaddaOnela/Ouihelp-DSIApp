// Décisions pures (sans appel réseau) liées au choix d'un site Ouihelp EXISTANT
// comme cible : quel site correspond à la source, et que faire d'un fichier qui
// s'y trouve déjà sous le même nom.

export interface MatchableSite {
  id: string
  name: string
  displayName: string | null
  webUrl: string | null
}

/** Segment d'URL d'un site (« https://x/sites/Ximi-arge/… » → « Ximi-arge »). */
export function siteAliasOf(webUrl: string | null): string | null {
  return webUrl?.split(/\/sites\//i)[1]?.split('/')[0] || null
}

/** URL comparable : minuscules, sans barre finale. */
export function normalizeSiteUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, '')
}

function normalizeTitle(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

export interface TargetMatch<T> {
  site: T
  /** 'url' = même alias ; 'title' = même titre, URL différente */
  reason: 'url' | 'title'
}

/**
 * Site Ouihelp identique à la source : même alias d'URL, sinon même titre.
 *
 * Le titre ne compte que s'il désigne UN SEUL site. Pas de correspondance
 * partielle : verser les documents d'un site dans un site « ressemblant » les
 * exposerait aux mauvais destinataires. Faute de certitude, l'opérateur cherche.
 */
export function matchTargetSite<T extends MatchableSite>(
  source: { name: string; webUrl: string },
  targets: T[],
): TargetMatch<T> | null {
  const alias = siteAliasOf(source.webUrl)?.toLowerCase()
  if (alias) {
    const byUrl = targets.find((t) => siteAliasOf(t.webUrl)?.toLowerCase() === alias)
    if (byUrl) return { site: byUrl, reason: 'url' }
  }
  const title = normalizeTitle(source.name)
  if (!title) return null
  const byTitle = targets.filter((t) => normalizeTitle(t.displayName ?? t.name) === title)
  return byTitle.length === 1 ? { site: byTitle[0]!, reason: 'title' } : null
}

/** SharePoint arrondit les dates à la seconde. */
const SAME_DATE_MS = 2_000

/**
 * Sort d'un fichier source dont un homonyme existe déjà côté Ouihelp :
 *  - `link`    : même fichier, on mémorise la correspondance sans rien transférer ;
 *  - `replace` : la source est plus récente ;
 *  - `keep`    : la version Ouihelp est plus récente, on ne l'écrase pas.
 *
 * La date prime sur la taille : SharePoint réécrit les propriétés des fichiers
 * Office à l'upload, leur taille change sans que le contenu ait bougé. À
 * l'inverse, une cible plus récente mais de même taille est un upload dont la
 * date d'origine n'a pas pu être réappliquée.
 */
export function decideExistingFile(
  source: { modifiedMs: number; size: number },
  target: { modifiedMs: number; size: number },
): 'link' | 'replace' | 'keep' {
  if (Math.abs(source.modifiedMs - target.modifiedMs) <= SAME_DATE_MS) return 'link'
  if (source.modifiedMs > target.modifiedMs) return 'replace'
  return source.size === target.size ? 'link' : 'keep'
}
