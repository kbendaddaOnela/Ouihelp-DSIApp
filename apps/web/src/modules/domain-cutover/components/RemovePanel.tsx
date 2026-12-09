import { CheckCircle2, Unplug } from 'lucide-react'
import type { DomainCutoverInventory } from '@dsi-app/shared'
import { usePermission } from '@/hooks/usePermission'
import { useRemoveDomain } from '../hooks'
import { TypedConfirm } from './TypedConfirm'

/**
 * Retrait du domaine du tenant ONELA. Proposé seulement quand le dernier inventaire ne montre
 * plus rien de bloquant ; le serveur refait la vérification avant d'appeler Microsoft.
 */
export function RemovePanel({ inventory, onDone }: { inventory: DomainCutoverInventory | undefined; onDone: () => void }) {
  const canExecute = usePermission('domain-cutover:execute')
  const remove = useRemoveDomain()
  const domain = inventory?.domain ?? 'onela.com'
  const ready = !!inventory && inventory.domainPresent && inventory.blockers.length === 0 && inventory.warnings.length === 0

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center gap-2">
        <Unplug className="h-4 w-4 text-red-600" />
        <h2 className="text-sm font-semibold text-gray-900">Retirer {domain} du tenant ONELA</h2>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Dernière étape côté ONELA. Ensuite : ajouter {domain} dans Entra Ouihelp (Domaines personnalisés), publier le TXT de
        vérification, puis nettoyer le DNS (autodiscover, selector1/2, MS=, include:spf.protection.outlook.com).
      </p>

      <div className="mt-3">
        {remove.isSuccess ? (
          <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            <CheckCircle2 className="h-4 w-4" /> {remove.data.message}
          </p>
        ) : !inventory ? (
          <p className="text-xs text-gray-500">Lancer l’inventaire d’abord.</p>
        ) : !inventory.domainPresent ? (
          <p className="text-xs text-emerald-700">{domain} n’est plus déclaré dans le tenant ONELA.</p>
        ) : !ready ? (
          <p className="text-xs text-amber-800">Pas encore possible : voir « Ce qui bloque encore le retrait » dans l’inventaire.</p>
        ) : !canExecute ? (
          <p className="text-xs text-gray-500">Réservé aux administrateurs.</p>
        ) : (
          <TypedConfirm
            expected={domain}
            label={`Retirer ${domain}`}
            pending={remove.isPending}
            onConfirm={(typed) => remove.mutate(typed, { onSuccess: onDone })}
          >
            <p className="text-xs text-red-800">Irréversible côté ONELA : le domaine devra être revérifié pour revenir.</p>
          </TypedConfirm>
        )}
        {remove.isError && <p className="mt-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{remove.error.message}</p>}
      </div>
    </section>
  )
}
