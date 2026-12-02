import { useEffect, useMemo, useState } from 'react'
import { Download, Eye, FlaskConical, History, Loader2, Rocket } from 'lucide-react'
import type { DomainCutoverActionRecord, DomainCutoverActionStatus, DomainCutoverRunRecord } from '@dsi-app/shared'
import { cn } from '@/lib/utils'
import { usePermission } from '@/hooks/usePermission'
import { useRun, useRuns, useStartRun } from '../hooks'
import { TypedConfirm } from './TypedConfirm'

const STATUS_LABEL: Record<DomainCutoverActionStatus, string> = {
  planned: 'Prévu',
  success: 'Fait',
  error: 'Erreur',
  skipped: 'Ignoré',
  manual: 'À la main',
}

const STATUS_CLS: Record<DomainCutoverActionStatus, string> = {
  planned: 'bg-indigo-50 text-indigo-700',
  success: 'bg-emerald-50 text-emerald-700',
  error: 'bg-red-50 text-red-700',
  skipped: 'bg-gray-100 text-gray-600',
  manual: 'bg-amber-50 text-amber-800',
}

const RUN_STATUS: Record<DomainCutoverRunRecord['status'], { label: string; cls: string }> = {
  running: { label: 'En cours', cls: 'text-indigo-700' },
  done: { label: 'Terminée', cls: 'text-emerald-700' },
  error: { label: 'En échec', cls: 'text-red-700' },
  interrupted: { label: 'Interrompue', cls: 'text-amber-700' },
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function downloadCsv(run: DomainCutoverRunRecord, actions: DomainCutoverActionRecord[]) {
  // Anti-formule Excel : une cellule qui commence par = + - @ est préfixée d'une apostrophe
  const esc = (v: string | null) => {
    let s = v ?? ''
    if (/^[=+\-@]/.test(s)) s = `'${s}`
    return `"${s.replace(/"/g, '""')}"`
  }
  const header = ['Objet', 'Type', 'Action', 'Avant', 'Après', 'Résultat', 'Détail', 'Date']
  const lines = [
    header.join(';'),
    ...actions.map((a) =>
      [a.objectName, a.objectType, a.action, a.before, a.after, STATUS_LABEL[a.status], a.detail, a.createdAt]
        .map(esc)
        .join(';')
    ),
  ]
  // BOM UTF-8 : sans lui, Excel affiche les accents en mojibake
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `bascule-onela-${run.kind}-${run.startedAt.slice(0, 16).replace(/[:T]/g, '-')}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function RunDetail({ runId }: { runId: string }) {
  const { data, isLoading } = useRun(runId)
  const [filter, setFilter] = useState<DomainCutoverActionStatus | 'all'>('all')
  const [search, setSearch] = useState('')

  const counts = useMemo(() => {
    const c: Partial<Record<DomainCutoverActionStatus, number>> = {}
    for (const a of data?.actions ?? []) c[a.status] = (c[a.status] ?? 0) + 1
    return c
  }, [data])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (data?.actions ?? []).filter(
      (a) =>
        (filter === 'all' || a.status === filter) &&
        (!q || `${a.objectName} ${a.before ?? ''} ${a.after ?? ''}`.toLowerCase().includes(q))
    )
  }, [data, filter, search])

  if (isLoading || !data) return <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
  const { run } = data

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium text-gray-900">
          {run.kind === 'simulation' ? 'Simulation' : 'Exécution'} du {fmt(run.startedAt)}
        </span>
        <span className={RUN_STATUS[run.status].cls}>{RUN_STATUS[run.status].label}</span>
        {run.phase && run.status === 'running' && <span className="text-gray-500">· {run.phase}</span>}
        <span className="text-gray-400">
          · {run.processed}/{run.total}
        </span>
        <button
          onClick={() => downloadCsv(run, data.actions)}
          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-gray-600 hover:bg-gray-100"
        >
          <Download className="h-3 w-3" /> CSV
        </button>
      </div>

      {run.status === 'running' && run.total > 0 && (
        <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
          <div className="h-full bg-indigo-500 transition-all" style={{ width: `${Math.round((run.processed / run.total) * 100)}%` }} />
        </div>
      )}
      {run.errorDetails && <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">{run.errorDetails}</p>}

      <div className="flex flex-wrap items-center gap-1.5">
        {(['all', 'planned', 'success', 'error', 'manual', 'skipped'] as const).map((s) => {
          const n = s === 'all' ? data.actions.length : (counts[s] ?? 0)
          if (s !== 'all' && n === 0) return null
          return (
            <button
              key={s}
              onClick={() => setFilter(s)}
              className={cn(
                'rounded-full px-2 py-0.5 text-xs',
                filter === s ? 'bg-gray-900 text-white' : s === 'all' ? 'bg-gray-100 text-gray-700' : STATUS_CLS[s]
              )}
            >
              {s === 'all' ? 'Tout' : STATUS_LABEL[s]} · {n}
            </button>
          )
        })}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filtrer par nom ou adresse"
          className="ml-auto w-56 rounded-md border border-gray-200 px-2 py-1 text-xs focus:outline-none"
        />
      </div>

      <div className="max-h-[28rem] overflow-auto rounded border border-gray-100">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-gray-50 text-gray-500">
            <tr>
              <th className="px-2 py-1 font-medium">Objet</th>
              <th className="px-2 py-1 font-medium">Action</th>
              <th className="px-2 py-1 font-medium">Avant → après</th>
              <th className="px-2 py-1 font-medium">Résultat</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 1000).map((a) => (
              <tr key={a.id} className="border-t border-gray-100 align-top">
                <td className="px-2 py-1 text-gray-800">
                  {a.objectName}
                  <span className="block text-gray-400">{a.objectType}</span>
                </td>
                <td className="px-2 py-1 text-gray-600">{a.action}</td>
                <td className="px-2 py-1 font-mono text-[11px] text-gray-700">
                  <span className="break-all">{a.before}</span>
                  {a.after && <span className="block break-all text-indigo-700">→ {a.after}</span>}
                </td>
                <td className="px-2 py-1">
                  <span className={cn('rounded px-1.5 py-0.5', STATUS_CLS[a.status])}>{STATUS_LABEL[a.status]}</span>
                  {a.detail && <span className="mt-0.5 block text-gray-500">{a.detail}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length > 1000 && <p className="p-2 text-xs text-gray-500">1 000 premières lignes affichées : export CSV pour le reste.</p>}
        {shown.length === 0 && <p className="p-3 text-xs text-gray-500">Aucune ligne.</p>}
      </div>
    </div>
  )
}

/** Simulation, exécution réelle et historique, avec le journal objet par objet. */
export function RunsPanel({ domain, syncEnabled }: { domain: string; syncEnabled: boolean | null }) {
  const canExecute = usePermission('domain-cutover:execute')
  const canSimulate = usePermission('migration:write')
  const { data: runs } = useRuns()
  const start = useStartRun()
  const [selected, setSelected] = useState<string | null>(null)
  const running = runs?.some((r) => r.status === 'running') ?? false

  // Ouvre automatiquement la dernière exécution
  useEffect(() => {
    if (!selected && runs?.[0]) setSelected(runs[0].id)
  }, [runs, selected])

  const launch = (kind: 'simulation' | 'execution', confirm?: string) =>
    start.mutate({ kind, confirm }, { onSuccess: (r) => setSelected(r.id) })

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center gap-2">
        <History className="h-4 w-4 text-indigo-600" />
        <h2 className="text-sm font-semibold text-gray-900">Renommage des objets ONELA</h2>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Chaque compte, boîte, groupe et contact quitte {domain} en gardant la partie locale de son adresse (
        <span className="font-mono">AREGOUFFRE@{domain}</span> →{' '}
        <span className="font-mono">aregouffre@onelaservices.onmicrosoft.com</span>) ; toutes ses adresses @{domain},
        alias compris, sont retirées. Ordre : UPN, puis Exchange (après 2 min de réplication), puis la corbeille Entra.
        Relancer ne refait que ce qui reste.
      </p>

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
            <FlaskConical className="h-3.5 w-3.5 text-indigo-600" /> Simulation
          </p>
          <p className="text-xs text-gray-500">Calcule tout ce qui serait fait, sans rien modifier. Possible même synchro active.</p>
          <button
            onClick={() => launch('simulation')}
            disabled={!canSimulate || running || start.isPending}
            className="flex w-fit items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {start.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
            Lancer une simulation
          </button>
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-red-200 p-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-red-800">
            <Rocket className="h-3.5 w-3.5" /> Exécution réelle (point de non-retour)
          </p>
          {!canExecute ? (
            <p className="text-xs text-gray-500">Réservée aux administrateurs.</p>
          ) : syncEnabled ? (
            <p className="text-xs text-amber-800">Bloquée : la synchro Entra Connect est encore active (voir l’inventaire).</p>
          ) : (
            <TypedConfirm
              expected={domain}
              label="Exécuter le renommage"
              pending={start.isPending}
              disabled={running}
              onConfirm={(typed) => launch('execution', typed)}
            >
              <p className="text-xs text-red-800">
                Après ça, les adresses @{domain} n’arrivent plus dans Exchange ONELA : le MX doit déjà pointer sur Google.
              </p>
            </TypedConfirm>
          )}
        </div>
      </div>

      {start.isError && <p className="mt-3 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{start.error.message}</p>}

      {runs && runs.length > 0 && (
        <div className="mt-5 grid gap-4 lg:grid-cols-[220px_1fr]">
          <ul className="flex max-h-[32rem] flex-col gap-1 overflow-auto">
            {runs.map((r) => (
              <li key={r.id}>
                <button
                  onClick={() => setSelected(r.id)}
                  className={cn(
                    'w-full rounded-md px-2 py-1.5 text-left text-xs',
                    selected === r.id ? 'bg-gray-100' : 'hover:bg-gray-50'
                  )}
                >
                  <span className={cn('font-medium', r.kind === 'execution' ? 'text-red-800' : 'text-gray-900')}>
                    {r.kind === 'simulation' ? 'Simulation' : 'Exécution'}
                  </span>{' '}
                  <span className="text-gray-400">{fmt(r.startedAt)}</span>
                  <span className={cn('block', RUN_STATUS[r.status].cls)}>
                    {RUN_STATUS[r.status].label}
                    <span className="text-gray-400">
                      {' '}
                      · {r.success > 0 && `${r.success} faits · `}
                      {r.errors > 0 && `${r.errors} erreurs · `}
                      {r.processed}/{r.total}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div>{selected && <RunDetail runId={selected} />}</div>
        </div>
      )}
    </section>
  )
}
