// Résolution « personne du service » → compte Google délégable.
//
// PIÈGE CENTRAL : côté Exchange une personne est `pnom@onela.com`, côté Google
// c'est `prenom.nom@onela.com` (adresse primaire). Les deux adresses n'ont donc
// RIEN en commun, et l'API de délégation Gmail exige l'adresse PRIMAIRE Google.
//
// SECOND PIÈGE, depuis la bascule onela.com (décembre 2026) : les mappings
// stockés en base (`migrations.gohUpn`, `account_creations.gohUpn`) datent
// d'avant la bascule et pointent encore sur le domaine de transition
// `@mig.onela.com`. Ce n'est plus l'adresse principale — au mieux un alias —
// et l'API de délégation la rejette par un 400 peu parlant. On repasse donc
// par l'annuaire avant de s'en servir : interrogé avec une ancienne adresse,
// il renvoie l'adresse principale actuelle.
//
// Ordre de résolution :
//   1. table `migrations`        → mapping onelaUpn → gohUpn établi à la migration
//   2. table `account_creations` → idem pour les arrivées post-migration
//   3. annuaire Google           → si l'adresse ONELA existe comme alias du compte
// Sinon on rend le candidat non résolu : l'UI demande de le choisir à la main.

import { inArray, or, sql } from 'drizzle-orm'
import { db } from '../../db/index'
import { migrations } from '../migration/schema'
import { accountCreations } from '../accounts/schema'
import { getGoogleUser } from '../../integrations/google/users'
import { resolveGooglePrimaryEmail } from '../../integrations/google/directory'

/**
 * Adresse Google principale ACTUELLE d'une adresse stockée ou saisie.
 *
 * Ne coûte un appel annuaire que pour les adresses restées sur le domaine de
 * transition : une fois les données à jour, le chemin nominal est gratuit.
 */
export async function currentGooglePrimary(address: string): Promise<string> {
  if (!/@mig\.onela\.com$/i.test(address.trim())) return address
  return resolveGooglePrimaryEmail(address.trim())
}

export interface ResolvedDelegate {
  sourceUpn: string
  googleEmail: string | null
  displayName: string | null
  resolvedVia: 'migration' | 'directory' | null
}

/** Résout en lot des UPN ONELA vers leurs comptes Google primaires. */
export async function resolveOnelaUpnsToGoogle(upns: string[]): Promise<ResolvedDelegate[]> {
  if (upns.length === 0) return []
  const wanted = upns.map((u) => u.toLowerCase())

  // 1+2. Mapping déjà connu en base (migrations utilisateurs / onboardings)
  const byUpn = new Map<string, { googleEmail: string; displayName: string | null }>()

  const migRows = await db
    .select({
      onelaUpn: migrations.onelaUpn,
      onelaEmail: migrations.onelaEmail,
      gohUpn: migrations.gohUpn,
      displayName: migrations.onelaDisplayName,
    })
    .from(migrations)
    .where(
      or(
        inArray(sql`LOWER(${migrations.onelaUpn})`, wanted),
        inArray(sql`LOWER(${migrations.onelaEmail})`, wanted),
      ),
    )
  for (const r of migRows) {
    if (!r.gohUpn) continue
    for (const key of [r.onelaUpn, r.onelaEmail]) {
      if (key && wanted.includes(key.toLowerCase())) {
        byUpn.set(key.toLowerCase(), { googleEmail: r.gohUpn, displayName: r.displayName })
      }
    }
  }

  const acctRows = await db
    .select({
      onelaUpn: accountCreations.onelaUpn,
      gohUpn: accountCreations.gohUpn,
      displayName: accountCreations.displayName,
    })
    .from(accountCreations)
    .where(inArray(sql`LOWER(${accountCreations.onelaUpn})`, wanted))
  for (const r of acctRows) {
    const key = r.onelaUpn.toLowerCase()
    if (!byUpn.has(key)) byUpn.set(key, { googleEmail: r.gohUpn, displayName: r.displayName })
  }

  // 3. Repli annuaire Google : l'adresse ONELA peut exister comme alias
  const out: ResolvedDelegate[] = []
  // Les mêmes comptes reviennent souvent d'une boîte à l'autre : on ne refait
  // pas l'aller-retour annuaire pour une adresse déjà résolue dans ce lot.
  const primaryCache = new Map<string, string>()
  for (const upn of upns) {
    const hit = byUpn.get(upn.toLowerCase())
    if (hit) {
      const key = hit.googleEmail.toLowerCase()
      let primary = primaryCache.get(key)
      if (!primary) {
        primary = await currentGooglePrimary(hit.googleEmail)
        primaryCache.set(key, primary)
      }
      out.push({
        sourceUpn: upn,
        googleEmail: primary,
        displayName: hit.displayName,
        resolvedVia: 'migration',
      })
      continue
    }
    try {
      const user = await getGoogleUser(upn)
      out.push({
        sourceUpn: upn,
        googleEmail: user?.primaryEmail ?? null,
        displayName: user?.displayName ?? null,
        resolvedVia: user ? 'directory' : null,
      })
    } catch (err) {
      console.warn(
        `[shared-delegates] résolution annuaire échouée pour ${upn}:`,
        err instanceof Error ? err.message : err,
      )
      out.push({ sourceUpn: upn, googleEmail: null, displayName: null, resolvedVia: null })
    }
  }
  return out
}

/** Vérifie qu'une adresse est bien un compte Google et renvoie son adresse primaire. */
export async function normalizeDelegateEmail(
  email: string,
): Promise<{ primaryEmail: string; displayName: string }> {
  const candidate = await currentGooglePrimary(email)
  const user = await getGoogleUser(candidate)
  if (!user) {
    const tried = candidate.toLowerCase() === email.toLowerCase() ? email : `${email} ni ${candidate}`
    throw new Error(
      `Aucun compte Google trouvé pour ${tried}. Depuis la bascule onela.com, ` +
        `l'adresse principale d'une personne est prenom.nom@onela.com.`,
    )
  }
  if (user.suspended) throw new Error(`Le compte ${user.primaryEmail} est suspendu`)
  return { primaryEmail: user.primaryEmail, displayName: user.displayName }
}
