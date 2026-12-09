import { CheckCircle2, ClipboardList, Loader2, Play, XCircle } from 'lucide-react'
import type { DomainCutoverInventory } from '@dsi-app/shared'
import { cn } from '@/lib/utils'

function Fact({ label, value, bad }: { label: string; value: string | number; bad?: boolean }) {
  return (
    <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-gray-400">{label}</p>
      <p className={cn('text-sm font-semibold', bad ? 'text-red-700' : 'text-gray-900')}>{value}</p>
    </div>
  )
}

/**
 * Inventaire en lecture seule : ce qui référence encore le domaine dans le tenant ONELA, et ce
 * qui empêche de le retirer. Sert aussi de vérification après l'exécution.
 */
export function InventoryPanel({
  data,
  pending,
  error,
  onRun,
}: {
  data: DomainCutoverInventory | undefined
  pending: boolean
  error: Error | null
  onRun: () => void
}) {
  const recipientsTotal = data?.recipients.reduce((a, r) => a + r.count, 0) ?? 0
  const referencesTotal = data?.references.reduce((a, r) => a + r.count, 0) ?? 0

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold text-gray-900">Inventaire et vérification</h2>
        </div>
        <button
          onClick={onRun}
          disabled={pending}
          className="flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
          {data ? 'Relancer' : 'Lancer l’inventaire'}
        </button>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Lecture seule du tenant ONELA (Entra et Exchange). À relancer après l’exécution : le retrait du domaine n’est
        possible que quand plus rien ne bloque.
      </p>

      {error && <p className="mt-3 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{error.message}</p>}

      {data && (
        <div className="mt-4 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Fact label="Tenant" value={`${data.tenant.displayName}`} />
            <Fact label={data.domain} value={data.domainPresent ? 'déclaré' : 'retiré'} />
            <Fact label="Synchro Entra Connect" value={data.sync.enabled ? 'active' : 'coupée'} bad={data.sync.enabled} />
            <Fact label="Comptes avec UPN sur le domaine" value={data.upnUsers.total} />
            <Fact label="Destinataires Exchange" value={recipientsTotal} />
            <Fact
              label="Références Entra"
              value={data.referencesRead ? referencesTotal : 'non lues'}
              bad={!data.referencesRead || referencesTotal > 0}
            />
            <Fact label="Corbeille Entra" value={data.deletedUsers} />
            <Fact label="Adresses SIP (Teams / Skype)" value={data.sipAddresses} />
            <Fact label="Sous-domaines" value={data.subdomains.length} bad={data.subdomains.length > 0} />
          </div>

          {data.domainPresent &&
            (data.blockers.length === 0 ? (
              <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                <CheckCircle2 className="h-4 w-4" /> Plus rien ne bloque : {data.domain} peut être retiré du tenant ONELA.
              </p>
            ) : (
              <div className="rounded-lg bg-amber-50 px-3 py-2">
                <p className="text-xs font-semibold text-amber-900">Ce qui bloque encore le retrait</p>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {data.blockers.map((b) => (
                    <li key={b} className="flex items-start gap-1.5 text-xs text-amber-800">
                      <XCircle className="mt-0.5 h-3 w-3 shrink-0" /> {b}
                    </li>
                  ))}
                </ul>
              </div>
            ))}

          {data.warnings.map((w) => (
            <p key={w} className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">
              {w}
            </p>
          ))}

          <div className="grid gap-4 sm:grid-cols-2">
            {data.recipients.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium text-gray-700">Destinataires Exchange par type</p>
                <table className="w-full text-left text-xs">
                  <tbody>
                    {data.recipients.map((r) => (
                      <tr key={r.type} className="border-t border-gray-100">
                        <td className="py-1 text-gray-600">{r.type}</td>
                        <td className="py-1 text-right font-medium text-gray-900">{r.count}</td>
                        <td className="py-1 pl-2 text-right text-gray-400">
                          {r.dirSynced > 0 && `${r.dirSynced} synchronisés`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.references.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium text-gray-700">Références Entra par type</p>
                <table className="w-full text-left text-xs">
                  <tbody>
                    {data.references.map((r) => (
                      <tr key={r.type} className="border-t border-gray-100">
                        <td className="py-1 text-gray-600">{r.type}</td>
                        <td className="py-1 text-right font-medium text-gray-900">{r.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {data.subdomains.length > 0 && (
            <p className="text-xs text-gray-600">
              Sous-domaines à retirer d’abord (Entra ONELA → Domaines) :{' '}
              <span className="font-mono">{data.subdomains.join(', ')}</span>
            </p>
          )}
          {data.applications.length > 0 && (
            <p className="text-xs text-gray-600">
              Applications à corriger à la main : {data.applications.map((a) => a.displayName).join(', ')}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
