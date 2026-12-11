// Accès Graph et Exchange Online (administration) au tenant ONELA : bascule onela.com, listes de diffusion.
//
// Exchange : API d'administration REST (`InvokeCommand`), le même canal que le routage des
// nouveaux arrivants (accounts/onelaRoutingService.ts). L'application ONELA doit avoir
// Exchange.ManageAsApp et un rôle Exchange qui permet de modifier boîtes, groupes et contacts
// (« Exchange Administrator » ou « Recipient Management »).
//
// Graph : lecture de l'organisation, des domaines, des utilisateurs et des applications ;
// écriture des UPN (User.ReadWrite.All), purge de la corbeille et retrait du domaine
// (Domain.ReadWrite.All).
import { fetchWithTimeout } from '../../lib/httpClient'
import { getAccessToken, getOnelaToken, onelaCreds } from './auth'

const GRAPH = 'https://graph.microsoft.com/v1.0'

export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

async function graphFetch(method: string, url: string, body?: unknown, extraHeaders?: Record<string, string>) {
  const token = await getOnelaToken()
  const res = await fetchWithTimeout(url.startsWith('http') ? url : `${GRAPH}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: 60_000,
  })
  if (!res.ok) {
    const text = await res.text()
    // Le message Graph utile est dans error.message
    let msg = text.slice(0, 400)
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg
    } catch {
      /* corps non JSON */
    }
    throw new GraphError(`Graph ${res.status} sur ${method} ${url.split('?')[0]} : ${msg}`, res.status)
  }
  if (res.status === 204) return undefined
  const text = await res.text()
  return text ? (JSON.parse(text) as unknown) : undefined
}

export async function graphGet<T>(path: string): Promise<T> {
  return (await graphFetch('GET', path)) as T
}

/** Toutes les pages d'une collection Graph. */
export async function graphList<T>(path: string, extraHeaders?: Record<string, string>): Promise<T[]> {
  const out: T[] = []
  let url: string | null = path
  while (url) {
    const body = (await graphFetch('GET', url, undefined, extraHeaders)) as {
      value: T[]
      '@odata.nextLink'?: string
    }
    out.push(...body.value)
    url = body['@odata.nextLink'] ?? null
  }
  return out
}

/** Une seule page d'une collection Graph (avec en-têtes, ex. ConsistencyLevel pour $search). */
export async function graphPage<T>(
  path: string,
  extraHeaders?: Record<string, string>
): Promise<{ value: T[]; '@odata.nextLink'?: string }> {
  return (await graphFetch('GET', path, undefined, extraHeaders)) as { value: T[]; '@odata.nextLink'?: string }
}

export async function graphPatch(path: string, body: unknown): Promise<void> {
  await graphFetch('PATCH', path, body)
}

export async function graphDelete(path: string): Promise<void> {
  await graphFetch('DELETE', path)
}

// ── Exchange Online ──────────────────────────────────────────────────────────

async function exchangeToken(): Promise<string> {
  const { tid, cid, sec } = onelaCreds()
  return getAccessToken(tid, cid, sec, 'https://outlook.office365.com/.default')
}

/**
 * Lance un cmdlet Exchange et renvoie toutes ses lignes. Les grosses réponses arrivent en
 * plusieurs pages (`@odata.nextLink`) : on rejoue la même requête sur le lien suivant.
 */
export async function invokeExchange<T = Record<string, unknown>>(
  cmdletName: string,
  parameters: Record<string, unknown>
): Promise<T[]> {
  const { tid } = onelaCreds()
  const body = JSON.stringify({ CmdletInput: { CmdletName: cmdletName, Parameters: parameters } })
  const out: T[] = []
  let url: string | null = `https://outlook.office365.com/adminapi/beta/${tid}/InvokeCommand`
  while (url) {
    const token = await exchangeToken()
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
      timeoutMs: 120_000,
    })
    const text = await res.text()
    if (!res.ok) {
      // Message lisible : Exchange renvoie l'exception PowerShell dans error.details / error.message
      let msg = text.slice(0, 600)
      try {
        const e = (JSON.parse(text) as { error?: { message?: string; details?: Array<{ message?: string }> } }).error
        msg = e?.details?.[0]?.message ?? e?.message ?? msg
      } catch {
        /* corps non JSON */
      }
      throw new Error(`Exchange ${cmdletName} (${res.status}) : ${msg}`)
    }
    const parsed = (text ? JSON.parse(text) : {}) as { value?: T[]; '@odata.nextLink'?: string }
    out.push(...(parsed.value ?? []))
    url = parsed['@odata.nextLink'] ?? null
  }
  return out
}
