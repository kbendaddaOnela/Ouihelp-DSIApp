/**
 * Adresses ONELA sous lesquelles chercher le compte Ouihelp d'un profil Windows.
 *
 * Décembre 2026 : `onela.com` est retiré du tenant ONELA pour être vérifié chez Ouihelp. Avant le
 * retrait, les comptes ONELA sont renommés `<même partie locale>@onelaservices.onmicrosoft.com`.
 * Un PC basculé APRÈS ce renommage remonte donc des profils sous la nouvelle adresse, alors que
 * la table `migrations` et les alias Ouihelp ne connaissent que `@onela.com`. Sans ce repli,
 * chaque profil ressortirait « aucun compte Ouihelp correspondant » et la DSI devrait saisir le
 * compte à la main, poste par poste.
 *
 * Le renommage garde la partie locale (script `tools/onela-domain/Retrait-OnelaCom.ps1`), c'est
 * ce qui rend la correspondance sûre : on ne devine rien, on remet l'ancien domaine.
 */

/** Domaine initial du tenant ONELA (surchargeable si le nom du tenant diffère). */
export function onelaInitialDomain(): string {
  return (process.env['ONELA_INITIAL_DOMAIN'] ?? 'onelaservices.onmicrosoft.com').toLowerCase()
}

/** Domaine de messagerie historique, celui que connaissent les tables de la DSI App. */
export const ONELA_MAIL_DOMAIN = 'onela.com'

/**
 * L'adresse remontée par l'agent, puis, si elle est sur le domaine initial du tenant ONELA, la
 * même partie locale sur `onela.com`. Sans doublon, en minuscules.
 */
export function onelaUpnCandidates(upn: string, initialDomain = onelaInitialDomain()): string[] {
  const clean = upn.trim().toLowerCase()
  if (!clean) return []
  const at = clean.lastIndexOf('@')
  if (at <= 0) return [clean]
  const local = clean.slice(0, at)
  const domain = clean.slice(at + 1)
  const out = [clean]
  if (domain === initialDomain.toLowerCase()) out.push(`${local}@${ONELA_MAIL_DOMAIN}`)
  return out
}
