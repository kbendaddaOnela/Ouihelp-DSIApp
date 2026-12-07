import { Globe } from 'lucide-react'
import { CoveragePanel } from './components/CoveragePanel'
import { InventoryPanel } from './components/InventoryPanel'
import { RunsPanel } from './components/RunsPanel'
import { RemovePanel } from './components/RemovePanel'
import { ChecklistPanel } from './components/ChecklistPanel'
import { useCoverage, useInventory } from './hooks'

const STEPS = [
  { n: 1, title: 'Couverture Google', text: '0 adresse manquante avant le MX' },
  { n: 2, title: 'Inventaire', text: 'synchro coupée, sous-domaines retirés' },
  { n: 3, title: 'Simulation', text: 'relire le plan objet par objet' },
  { n: 4, title: 'Exécution', text: 'une fois le MX sur Google' },
  { n: 5, title: 'Vérifier et retirer', text: 'inventaire sans blocage, puis retrait' },
]

/**
 * Module « Bascule onela.com » : retirer le domaine du tenant ONELA pour le déclarer chez
 * Ouihelp. Remplace le script PowerShell Retrait-OnelaCom.ps1 (gardé en secours).
 */
export default function DomainCutoverPage() {
  const inventory = useInventory()
  // Remontés ici : la check-list lit le dernier inventaire et le dernier contrôle de couverture
  const coverage = useCoverage()
  const domain = inventory.data?.domain ?? 'onela.com'

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <header>
        <div className="flex items-center gap-2">
          <Globe className="h-5 w-5 text-indigo-600" />
          <h1 className="text-2xl font-semibold text-gray-900">Bascule {domain}</h1>
        </div>
        <p className="mt-1 text-sm text-gray-500">
          Retirer {domain} du tenant ONELA pour le déclarer chez Ouihelp. Les objets ONELA passent sur
          onelaservices.onmicrosoft.com ; les adresses @{domain} vivent désormais chez Google.
        </p>
        <ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {STEPS.map((s) => (
            <li key={s.n} className="rounded-lg border border-gray-200 bg-white px-3 py-2">
              <p className="text-xs font-semibold text-gray-900">
                <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-indigo-600 text-[10px] text-white">
                  {s.n}
                </span>
                {s.title}
              </p>
              <p className="mt-0.5 text-[11px] text-gray-500">{s.text}</p>
            </li>
          ))}
        </ol>
      </header>

      <ChecklistPanel inventory={inventory.data} coverage={coverage.data} />
      <CoveragePanel check={coverage} />
      <InventoryPanel
        data={inventory.data}
        pending={inventory.isPending}
        error={inventory.error}
        onRun={() => inventory.mutate()}
      />
      <RunsPanel domain={domain} syncEnabled={inventory.data ? inventory.data.sync.enabled : null} />
      <RemovePanel inventory={inventory.data} onDone={() => inventory.mutate()} />
    </div>
  )
}
