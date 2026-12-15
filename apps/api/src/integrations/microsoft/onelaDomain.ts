/**
 * Adresses ONELA depuis la bascule du 15/12/2026.
 *
 * `onela.com` a quitté le tenant ONELA pour le tenant Ouihelp. Les comptes et boîtes ONELA y
 * existent toujours, renommés `<même partie locale>@onelaservices.onmicrosoft.com`, alors que les
 * tables de la DSI App (`migrations`, `account_creations`…) gardent l'adresse historique
 * `@onela.com`. On traduit à la frontière : adresse du tenant dans les appels vers ONELA, adresse
 * historique dans tout ce qui en revient. Sans ça, une migration lancée aujourd'hui enregistrerait
 * une adresse onmicrosoft.com et la poserait ensuite comme alias Google.
 */

/** Domaine de messagerie historique, celui que connaissent les tables de la DSI App. */
export const ONELA_MAIL_DOMAIN = 'onela.com'

/** Domaine initial du tenant ONELA (surchargeable si le nom du tenant diffère). */
export function onelaInitialDomain(): string {
  return (process.env['ONELA_INITIAL_DOMAIN'] ?? 'onelaservices.onmicrosoft.com').toLowerCase()
}

function swapDomain(address: string, from: string, to: string): string {
  const clean = address.trim()
  const at = clean.lastIndexOf('@')
  if (at <= 0 || clean.slice(at + 1).toLowerCase() !== from) return clean
  return `${clean.slice(0, at)}@${to}`
}

/** `x@onela.com` → `x@onelaservices.onmicrosoft.com`. Tout autre domaine est rendu tel quel. */
export function toOnelaTenantAddress(address: string): string {
  return swapDomain(address, ONELA_MAIL_DOMAIN, onelaInitialDomain())
}

/** `x@onelaservices.onmicrosoft.com` → `x@onela.com`. Tout autre domaine est rendu tel quel. */
export function toOnelaMailAddress(address: string): string {
  return swapDomain(address, onelaInitialDomain(), ONELA_MAIL_DOMAIN)
}

// ── Comptes Ouihelp des collaborateurs ONELA ──────────────────────────────────

/** Domaine de transition utilisé avant la bascule ; les comptes existants y ont encore leur UPN. */
const TRANSITION_DOMAIN = 'mig.onela.com'

/** UPN Ouihelp d'un nouveau compte : directement en `@onela.com`. */
export function newOuihelpUpn(localPart: string): string {
  return `${localPart}@${ONELA_MAIL_DOMAIN}`
}

/** `x@mig.onela.com` → `x@onela.com`, pour un compte pas encore créé. */
export function toNewOuihelpUpn(upn: string): string {
  return swapDomain(upn, TRANSITION_DOMAIN, ONELA_MAIL_DOMAIN)
}

/**
 * UPN sous lesquels la même personne peut déjà exister chez Ouihelp. Entra laisserait créer
 * `jean.dupont@onela.com` à côté de `jean.dupont@mig.onela.com` : on vérifie les deux.
 */
export function ouihelpUpnVariants(upn: string): string[] {
  return [...new Set([upn, swapDomain(upn, ONELA_MAIL_DOMAIN, TRANSITION_DOMAIN), toNewOuihelpUpn(upn)])]
}
