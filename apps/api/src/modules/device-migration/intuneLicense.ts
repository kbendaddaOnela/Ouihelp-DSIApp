import { getMsToken, ouihelpCreds } from '../../integrations/microsoft/auth'

/**
 * Licence Intune d'un compte Ouihelp, attribuée depuis la DSI App quand l'aperçu des profils
 * la signale manquante (bascule en place). Par défaut EMS E3 (skuPartNumber « EMS », qui
 * inclut INTUNE_A).
 *
 * Droits Graph applicatifs de l'app Ouihelp : Organization.Read.All (licences du tenant) et
 * LicenseAssignment.ReadWrite.All ou User.ReadWrite.All (attribution, localisation).
 */

const GRAPH = 'https://graph.microsoft.com/v1.0'
const SKU_PART = process.env['DEVICE_MIGRATION_LICENSE_SKU'] ?? 'EMS'

interface SubscribedSku {
  skuId: string
  skuPartNumber: string
  consumedUnits: number
  prepaidUnits: { enabled: number }
}

async function call(
  token: string,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  body?: unknown
): Promise<{ status: number; json: unknown; text: string }> {
  const res = await fetch(`${GRAPH}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

function fail(label: string, r: { status: number; text: string }): never {
  const hint = r.status === 403 ? ' (permission applicative manquante ?)' : ''
  throw new Error(`${label} : HTTP ${r.status}${hint} ${r.text.slice(0, 200)}`)
}

/** Attribue la licence au compte Ouihelp ; renvoie le nombre de licences encore libres. */
export async function assignIntuneLicense(
  upn: string
): Promise<{ sku: string; remaining: number }> {
  const c = ouihelpCreds()
  const token = await getMsToken(c.tid, c.cid, c.sec)

  const skus = await call(
    token,
    'GET',
    '/subscribedSkus?$select=skuId,skuPartNumber,consumedUnits,prepaidUnits'
  )
  if (skus.status !== 200) fail('Lecture des licences du tenant', skus)
  const sku = ((skus.json as { value?: SubscribedSku[] })?.value ?? []).find(
    (s) => s.skuPartNumber === SKU_PART
  )
  if (!sku) throw new Error(`Licence ${SKU_PART} absente du tenant Ouihelp`)
  const free = sku.prepaidUnits.enabled - sku.consumedUnits
  if (free <= 0)
    throw new Error(`Plus aucune licence ${SKU_PART} disponible (${sku.consumedUnits} attribuées)`)

  const user = await call(
    token,
    'GET',
    `/users/${encodeURIComponent(upn)}?$select=id,usageLocation`
  )
  if (user.status === 404) throw new Error(`Compte Ouihelp ${upn} introuvable`)
  if (user.status !== 200) fail(`Lecture du compte ${upn}`, user)
  const u = user.json as { id: string; usageLocation: string | null }
  // Sans pays d'utilisation, Entra refuse toute attribution de licence
  if (!u.usageLocation) {
    const loc = await call(token, 'PATCH', `/users/${u.id}`, { usageLocation: 'FR' })
    if (loc.status >= 300) fail(`Pays d'utilisation de ${upn}`, loc)
  }
  const r = await call(token, 'POST', `/users/${u.id}/assignLicense`, {
    addLicenses: [{ skuId: sku.skuId, disabledPlans: [] }],
    removeLicenses: [],
  })
  if (r.status >= 300) fail(`Attribution de la licence ${SKU_PART} à ${upn}`, r)
  return { sku: SKU_PART, remaining: free - 1 }
}
