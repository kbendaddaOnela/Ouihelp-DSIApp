import { useMemo, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, CircleDashed, ListChecks, Loader2, StickyNote } from 'lucide-react'
import {
  DOMAIN_CUTOVER_CHECKLIST,
  type ChecklistAutoCheck,
  type ChecklistItem,
  type ChecklistItemState,
  type DomainCoverage,
  type DomainCutoverInventory,
} from '@dsi-app/shared'
import { cn } from '@/lib/utils'
import { usePermission } from '@/hooks/usePermission'
import { useChecklist, useUpdateChecklistItem } from '../hooks'

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

/**
 * Indicateur tiré du dernier inventaire / contrôle affiché sur la page : true = vérifié,
 * false = pas encore, null = rien de chargé pour le dire. Ne coche rien tout seul.
 */
function autoStatus(
  check: ChecklistAutoCheck,
  inv: DomainCutoverInventory | undefined,
  cov: DomainCoverage | undefined
): { ok: boolean; label: string } | null {
  if (check === 'coverage-zero') {
    if (!cov) return null
    const left = cov.totals.manquante + cov.totals.erreur
    return { ok: left === 0, label: left === 0 ? 'Contrôle : 0 manquant' : `Contrôle : ${left} manquant(s) ou en erreur` }
  }
  if (!inv) return null
  switch (check) {
    case 'sync-off':
      return { ok: !inv.sync.enabled, label: inv.sync.enabled ? 'Inventaire : synchro encore active' : 'Inventaire : synchro coupée' }
    case 'no-subdomain':
      return {
        ok: inv.subdomains.length === 0,
        label: inv.subdomains.length === 0 ? 'Inventaire : aucun sous-domaine' : `Inventaire : ${inv.subdomains.join(', ')}`,
      }
    case 'references-read':
      return { ok: inv.referencesRead, label: inv.referencesRead ? 'Inventaire : références lisibles' : 'Inventaire : références non lues (droits)' }
    case 'no-blockers':
      return {
        ok: inv.domainPresent ? inv.blockers.length === 0 && inv.warnings.length === 0 : true,
        label: !inv.domainPresent || (inv.blockers.length === 0 && inv.warnings.length === 0)
          ? 'Inventaire : plus rien ne bloque'
          : `Inventaire : ${inv.blockers.length} blocage(s)`,
      }
    case 'domain-removed':
      return { ok: !inv.domainPresent, label: inv.domainPresent ? `Inventaire : ${inv.domain} encore déclaré` : `Inventaire : ${inv.domain} retiré` }
  }
}

function ItemRow({
  item,
  state,
  canWrite,
  inventory,
  coverage,
}: {
  item: ChecklistItem
  state: ChecklistItemState | undefined
  canWrite: boolean
  inventory: DomainCutoverInventory | undefined
  coverage: DomainCoverage | undefined
}) {
  const update = useUpdateChecklistItem()
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState(state?.note ?? '')
  const done = state?.done ?? false
  const auto = item.auto ? autoStatus(item.auto, inventory, coverage) : null

  return (
    <li className={cn('flex gap-3 border-t border-gray-100 px-3 py-2.5', done && 'bg-emerald-50/40')}>
      <button
        onClick={() => update.mutate({ itemId: item.id, done: !done })}
        disabled={!canWrite || update.isPending}
        className="mt-0.5 shrink-0 disabled:cursor-not-allowed"
        aria-label={done ? 'Marquer à faire' : 'Marquer fait'}
      >
        {update.isPending ? (
          <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
        ) : done ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
        ) : (
          <CircleDashed className={cn('h-4 w-4', item.critical ? 'text-red-400' : 'text-gray-400')} />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {item.when && <span className="text-xs font-semibold text-indigo-700">{item.when}</span>}
          <span className={cn('text-sm', done ? 'text-gray-500 line-through decoration-gray-300' : 'text-gray-900')}>
            {item.title}
          </span>
          {item.critical && !done && (
            <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-700">
              critique
            </span>
          )}
          {item.where.map((w) => (
            <span key={w} className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600">
              {w}
            </span>
          ))}
        </div>
        {item.detail && <p className="mt-0.5 text-xs text-gray-500">{item.detail}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          {auto && (
            <span className={auto.ok ? 'text-emerald-700' : 'text-amber-700'}>
              {auto.ok ? '✓' : '•'} {auto.label}
            </span>
          )}
          {done && state?.doneBy && (
            <span className="text-gray-400">
              Fait par {state.doneBy}
              {state.doneAt && ` le ${fmt(state.doneAt)}`}
            </span>
          )}
          {state?.note && !editing && <span className="text-gray-600">Note : {state.note}</span>}
          {canWrite && !editing && (
            <button
              onClick={() => {
                setNote(state?.note ?? '')
                setEditing(true)
              }}
              className="flex items-center gap-0.5 text-gray-400 hover:text-gray-700"
            >
              <StickyNote className="h-3 w-3" /> {state?.note ? 'Modifier la note' : 'Note'}
            </button>
          )}
        </div>
        {editing && (
          <div className="mt-1.5 flex items-center gap-2">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ex. : fait par Jean, ticket #123, reporté au 11/12…"
              className="w-full max-w-md rounded-md border border-gray-300 px-2 py-1 text-xs focus:border-indigo-400 focus:outline-none"
              autoFocus
            />
            <button
              onClick={() =>
                update.mutate({ itemId: item.id, done, note: note.trim() || null }, { onSuccess: () => setEditing(false) })
              }
              className="rounded-md bg-indigo-600 px-2 py-1 text-xs text-white hover:bg-indigo-700"
            >
              Enregistrer
            </button>
            <button onClick={() => setEditing(false)} className="text-xs text-gray-500 hover:text-gray-800">
              Annuler
            </button>
          </div>
        )}
        {update.isError && <p className="mt-1 text-xs text-red-700">{update.error.message}</p>}
      </div>
    </li>
  )
}

/** Check-list complète de la bascule, partagée par l'équipe (état en base). */
export function ChecklistPanel({
  inventory,
  coverage,
}: {
  inventory: DomainCutoverInventory | undefined
  coverage: DomainCoverage | undefined
}) {
  const canWrite = usePermission('migration:write')
  const { data, isLoading, error } = useChecklist()
  const byId = useMemo(() => new Map((data ?? []).map((s) => [s.itemId, s])), [data])
  const [closed, setClosed] = useState<Set<string>>(new Set(['after']))

  const all = DOMAIN_CUTOVER_CHECKLIST.flatMap((p) => p.items)
  const doneCount = all.filter((i) => byId.get(i.id)?.done).length

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ListChecks className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold text-gray-900">Check-list de la bascule</h2>
        </div>
        <span className="text-xs text-gray-500">
          {doneCount} / {all.length} faites
        </span>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Toutes les étapes, dans l’ordre, avec l’outil où elles se font. Cochées pour toute l’équipe. Les indications en
        vert ou orange viennent du dernier inventaire ou contrôle lancé sur cette page : elles ne cochent rien seules.
      </p>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-gray-100">
        <div className="h-full bg-emerald-500 transition-all" style={{ width: `${Math.round((doneCount / all.length) * 100)}%` }} />
      </div>

      {error && <p className="mt-3 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{error.message}</p>}
      {isLoading && <Loader2 className="mt-3 h-4 w-4 animate-spin text-gray-400" />}

      {data && (
        <div className="mt-4 flex flex-col gap-3">
          {DOMAIN_CUTOVER_CHECKLIST.map((phase) => {
            const phaseDone = phase.items.filter((i) => byId.get(i.id)?.done).length
            const isClosed = closed.has(phase.id)
            return (
              <div key={phase.id} className="overflow-hidden rounded-lg border border-gray-200">
                <button
                  onClick={() =>
                    setClosed((prev) => {
                      const next = new Set(prev)
                      if (next.has(phase.id)) next.delete(phase.id)
                      else next.add(phase.id)
                      return next
                    })
                  }
                  className="flex w-full items-center gap-2 bg-gray-50 px-3 py-2 text-left"
                >
                  {isClosed ? <ChevronRight className="h-4 w-4 text-gray-400" /> : <ChevronDown className="h-4 w-4 text-gray-400" />}
                  <span className="text-sm font-semibold text-gray-900">{phase.title}</span>
                  <span className="text-xs text-gray-500">· {phase.dates}</span>
                  <span
                    className={cn(
                      'ml-auto text-xs',
                      phaseDone === phase.items.length ? 'font-medium text-emerald-700' : 'text-gray-500'
                    )}
                  >
                    {phaseDone} / {phase.items.length}
                  </span>
                </button>
                {!isClosed && (
                  <>
                    {phase.note && <p className="border-t border-gray-100 px-3 py-1.5 text-xs text-gray-600">{phase.note}</p>}
                    <ul>
                      {phase.items.map((item) => (
                        <ItemRow
                          key={item.id}
                          item={item}
                          state={byId.get(item.id)}
                          canWrite={canWrite}
                          inventory={inventory}
                          coverage={coverage}
                        />
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
