import { SignJWT, importPKCS8 } from 'jose'
import { fetchWithTimeout } from '../../lib/httpClient'

interface TokenCache {
  token: string
  expiresAt: number
}

const googleTokenCache = new Map<string, TokenCache>()

// Récupère un access_token Google en impersonant un user, pour un scope donné.
// La même SA private key sert pour tous les scopes/users (DwD).
export async function getGoogleAccessTokenForUser(impersonate: string, scope: string): Promise<string> {
  const cacheKey = `${impersonate}|${scope}`
  const cached = googleTokenCache.get(cacheKey)
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token

  const saEmail = process.env['GOOGLE_SA_EMAIL']
  const saPrivateKeyRaw = process.env['GOOGLE_SA_PRIVATE_KEY']
  if (!saEmail || !saPrivateKeyRaw) throw new Error('GOOGLE_SA_EMAIL ou GOOGLE_SA_PRIVATE_KEY manquant')

  const saPrivateKey = saPrivateKeyRaw.replace(/\\n/g, '\n')
  const privateKey = await importPKCS8(saPrivateKey, 'RS256')

  const now = Math.floor(Date.now() / 1000)
  const assertion = await new SignJWT({ scope, sub: impersonate })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(saEmail)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey)

  const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Google OAuth error (${res.status}) impersonating ${impersonate}: ${err.slice(0, 400)}`)
  }

  const tokenBody = await res.text()
  if (!tokenBody.trim()) {
    throw new Error(`Google OAuth réponse vide impersonating ${impersonate} (le user n'a peut-être pas Gmail/le service requis activé)`)
  }
  let data: { access_token: string; expires_in: number }
  try {
    data = JSON.parse(tokenBody)
  } catch {
    throw new Error(`Google OAuth JSON invalide impersonating ${impersonate}: ${tokenBody.slice(0, 300)}`)
  }
  googleTokenCache.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 })
  return data.access_token
}

async function getGoogleAccessToken(): Promise<string> {
  const adminEmail = process.env['GOOGLE_ADMIN_EMAIL']
  if (!adminEmail) throw new Error('GOOGLE_ADMIN_EMAIL manquant')
  return getGoogleAccessTokenForUser(adminEmail, 'https://www.googleapis.com/auth/admin.directory.user')
}

export async function googleUserExists(email: string): Promise<boolean> {
  const token = await getGoogleAccessToken()
  const res = await fetchWithTimeout(
    `https://admin.googleapis.com/admin/directory/v1/users/${encodeURIComponent(email)}?projection=basic`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  return res.status === 200
}

/**
 * Résout l'adresse principale Google actuelle d'un compte à partir d'une adresse
 * connue (principale, alias, ou ancienne adresse d'avant une bascule de domaine).
 *
 * Indispensable depuis la bascule onela.com : les comptes stockés en base en
 * `@mig.onela.com` sont désormais `@onela.com` côté Google, et l'impersonation
 * DwD exige l'adresse exacte que l'annuaire reconnaît — sinon Google renvoie
 * `invalid_grant / Invalid email or User ID`.
 *
 * Stratégie : on interroge l'annuaire sur l'adresse fournie (un alias y est
 * résolu vers la principale) ; si elle n'existe plus, on tente la variante
 * `@onela.com`. En dernier recours on renvoie l'adresse d'origine (l'appelant
 * obtiendra alors une erreur explicite plutôt qu'un comportement silencieux).
 */
export async function resolveGooglePrimaryEmail(address: string): Promise<string> {
  const swapped = address.replace(/@mig\.onela\.com$/i, '@onela.com')
  const candidates = swapped !== address ? [address, swapped] : [address]
  try {
    return (await findGooglePrimaryEmail(candidates)) ?? address
  } catch {
    return address
  }
}

/**
 * Cherche un compte Google à partir de plusieurs adresses possibles (principale
 * ou alias) et renvoie son adresse principale actuelle, ou null si aucune
 * n'existe dans l'annuaire. Lève une erreur sur une réponse autre que 200/404
 * (ne pas confondre une panne avec un compte absent).
 */
export async function findGooglePrimaryEmail(candidates: string[]): Promise<string | null> {
  const token = await getGoogleAccessToken()
  for (const candidate of [...new Set(candidates.map((c) => c.trim()).filter(Boolean))]) {
    const res = await fetchWithTimeout(
      `https://admin.googleapis.com/admin/directory/v1/users/${encodeURIComponent(candidate)}?projection=basic&fields=primaryEmail`,
      { headers: { Authorization: `Bearer ${token}` } }
    )
    if (res.status === 200) {
      const data = (await res.json()) as { primaryEmail?: string }
      return data.primaryEmail || candidate
    }
    if (res.status !== 404) {
      throw new Error(`Google lookup ${candidate} (${res.status}): ${(await res.text()).slice(0, 200)}`)
    }
  }
  return null
}

/** Déplace un utilisateur Google vers une OU donnée (ex: /ONELA) */
export async function moveUserToOu(userEmail: string, ouPath: string): Promise<void> {
  const token = await getGoogleAccessToken()
  const res = await fetchWithTimeout(
    `https://admin.googleapis.com/admin/directory/v1/users/${encodeURIComponent(userEmail)}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgUnitPath: ouPath }),
    }
  )
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Google move OU error (${res.status}): ${err}`)
  }
}

export async function addGoogleAlias(userEmail: string, alias: string): Promise<void> {
  const token = await getGoogleAccessToken()
  const res = await fetchWithTimeout(
    `https://admin.googleapis.com/admin/directory/v1/users/${encodeURIComponent(userEmail)}/aliases`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias }),
    }
  )

  if (!res.ok) {
    const err = await res.text()
    // 409 = alias déjà existant — pas une erreur bloquante
    if (res.status === 409) return
    throw new Error(`Google alias error (${res.status}): ${err}`)
  }
}

/**
 * Compte, en direct dans l'annuaire Google Workspace, les comptes présents dans
 * une OU donnée (par défaut /onela.com) — c'est la population « déjà migrée »
 * côté Ouihelp. Pagine via nextPageToken (500/page).
 */
export async function countUsersInOu(ouPath: string): Promise<number> {
  const token = await getGoogleAccessToken()
  let count = 0
  let pageToken: string | undefined
  do {
    const params = new URLSearchParams({
      customer: process.env['GOOGLE_CUSTOMER_ID'] || 'my_customer',
      query: `orgUnitPath='${ouPath}'`,
      maxResults: '500',
      projection: 'basic',
      fields: 'nextPageToken,users/primaryEmail',
    })
    if (pageToken) params.set('pageToken', pageToken)
    const res = await fetchWithTimeout(
      `https://admin.googleapis.com/admin/directory/v1/users?${params.toString()}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )
    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Google list OU error (${res.status}): ${err.slice(0, 300)}`)
    }
    const data = (await res.json()) as { users?: unknown[]; nextPageToken?: string }
    count += data.users?.length ?? 0
    pageToken = data.nextPageToken
  } while (pageToken)
  return count
}

/**
 * Pose la signature Gmail sur une adresse send-as du compte et la définit comme
 * adresse par défaut (nouveaux mails + réponses utiliseront cette adresse et sa
 * signature). Impersonne le propriétaire de la boîte (userEmail). Scopes DwD
 * requis : gmail.settings.basic ET gmail.settings.sharing (ce dernier est
 * obligatoire pour modifier un send-as NON primaire, ex. l'alias @onela.com).
 */
export async function setGmailSignature(userEmail: string, sendAsEmail: string, signatureHtml: string): Promise<void> {
  const token = await getGoogleAccessTokenForUser(
    userEmail,
    'https://www.googleapis.com/auth/gmail.settings.basic https://www.googleapis.com/auth/gmail.settings.sharing'
  )
  const res = await fetchWithTimeout(
    `https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs/${encodeURIComponent(sendAsEmail)}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: signatureHtml, isDefault: true }),
    }
  )
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Gmail signature error (${res.status}) pour ${sendAsEmail}: ${err.slice(0, 300)}`)
  }
}
