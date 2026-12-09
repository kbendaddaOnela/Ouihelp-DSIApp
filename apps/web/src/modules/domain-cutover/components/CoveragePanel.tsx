import { useMemo, useState, type ReactNode } from 'react'
import { Download, Globe, Loader2, Play } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { DomainCoverage, DomainCoverageRow } from '@dsi-app/shared'
import type { useCoverage } from '../hooks'

/**
 * Chaque objet ONELA qui porte une adresse @onela.com doit avoir son équivalent AVANT de pointer
 * le MX sur Google : dans Entra Ouihelp en @mig.onela.com (Google suit par SCIM), ou à défaut
 * directement chez Google (BAL partagées, listes). Sinon l'expéditeur reçoit un rejet.
 */
type Status = DomainCoverageRow['status']
type Mx = DomainCoverageRow['mx']
type Filter = Status | 'all' | 'covered' | `mx-${Mx}`

const STATUS_LABEL: Record<Status, string> = {
  entra: 'Entra Ouihelp',
  google: 'Google',
  manquante: 'Manquant',
  erreur: 'Erreur',
}

const STATUS_CLS: Record<Status, string> = {
  entra: 'text-emerald-700',
  google: 'text-emerald-700',
  manquante: 'text-red-700',
  erreur: 'text-amber-700',
}

const MX_LABEL: Record<Mx, string> = {
  ok: 'Acceptée',
  'a-confirmer': 'À confirmer',
  refusee: 'Refusée',
}

const MX_CLS: Record<Mx, string> = {
  ok: 'text-emerald-700',
  'a-confirmer': 'text-amber-700',
  refusee: 'text-red-700',
}

const KIND_LABEL: Record<DomainCoverageRow['sourceKind'], string> = {
  user: 'Utilisateur / BAL',
  group: 'Groupe',
  contact: 'Contact',
}

function downloadCsv(data: DomainCoverage, rows: DomainCoverageRow[]) {
  // Anti-formule Excel : une cellule qui commence par = + - @ est préfixée d'une apostrophe
  const esc = (v: string | number | boolean | null) => {
    let s = String(v ?? '')
    if (/^[=+\-@]/.test(s)) s = `'${s}`
    return `"${s.replace(/"/g, '""')}"`
  }
  const header = [
    'Objet ONELA',
    'Type',
    'Adresses @onela.com',
    'UPN ONELA',
    'Compte ONELA actif',
    'Statut',
    'Correspondance',
    'Détail',
    'Gmail après bascule MX',
    'Reçu par (Google)',
    'Adresses refusées par Gmail',
  ]
  const lines = [
    header.join(';'),
    ...rows.map((r) =>
      [
        esc(r.sourceName),
        esc(KIND_LABEL[r.sourceKind]),
        esc(r.addresses.join(' ')),
        esc(r.sourceUpn),
        esc(r.sourceEnabled === null ? '' : r.sourceEnabled ? 'oui' : 'non'),
        esc(STATUS_LABEL[r.status]),
        esc(r.target),
        esc(r.detail),
        esc(MX_LABEL[r.mx]),
        esc(r.mxTarget),
        esc(r.mxRefused.join(' ')),
      ].join(';')
    ),
  ]
  // BOM UTF-8 : sans lui, Excel affiche les accents en mojibake
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `couverture-onela-com-${data.generatedAt.slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function Chip({
  active,
  onClick,
  className,
  children,
}: {
  active: boolean
  onClick: () => void
  className: string
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={cn('rounded-full px-2 py-0.5 transition-colors', active ? 'bg-gray-900 text-white' : className)}
    >
      {children}
    </button>
  )
}

export function CoveragePanel({ check }: { check: ReturnType<typeof useCoverage> }) {
  const data = check.data
  const [filter, setFilter] = useState<Filter>('mx-refusee')
  const [hideDisabled, setHideDisabled] = useState(false)

  const shown = useMemo(() => {
    if (!data) return []
    return data.rows.filter(
      (r) =>
        (filter === 'all' ||
          (filter === 'covered'
            ? r.status === 'entra' || r.status === 'google'
            : filter.startsWith('mx-')
              ? `mx-${r.mx}` === filter
              : r.status === filter)) &&
        !(hideDisabled && r.sourceEnabled === false)
    )
  }, [data, filter, hideDisabled])

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold text-gray-900">Adresses couvertes chez Ouihelp</h2>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <button
              onClick={() => downloadCsv(data, shown)}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-gray-100"
              title="Exporte les lignes affichées"
            >
              <Download className="h-3 w-3" /> CSV
            </button>
          )}
          <button
            onClick={() => check.mutate()}
            disabled={check.isPending}
            className="flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {check.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            {data ? 'Relancer le contrôle' : 'Lancer le contrôle'}
          </button>
        </div>
      </div>

      <p className="mt-2 text-xs text-gray-500">
        Pour chaque objet ONELA portant une adresse @onela.com : cherche la même partie locale en @mig.onela.com dans
        Entra Ouihelp (Google suivra par SCIM), sinon directement chez Google (BAL partagées, listes). En plus, chaque
        adresse @onela.com est cherchée telle quelle dans l’annuaire Google : c’est ce que Gmail acceptera une fois
        le MX basculé. « Refusée » = rejet à l’expéditeur. « À confirmer » = n’existe qu’en @mig.onela.com, acceptée
        seulement si onela.com est domaine alias de mig.onela.com dans la console Google. Compter une à deux minutes.
      </p>

      {check.isError && (
        <p className="mt-3 rounded bg-red-50 px-2 py-1 text-xs text-red-700">
          {check.error instanceof Error ? check.error.message : 'Contrôle impossible'}
        </p>
      )}

      {data && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Chip active={filter === 'all'} onClick={() => setFilter('all')} className="bg-gray-100 text-gray-700 hover:bg-gray-200">
              {data.totals.total} objets · {data.totals.addresses} adresses
            </Chip>
            <Chip active={filter === 'covered'} onClick={() => setFilter('covered')} className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100">
              {data.totals.entra + data.totals.google} couverts
            </Chip>
            <Chip active={filter === 'entra'} onClick={() => setFilter('entra')} className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100">
              {data.totals.entra} Entra Ouihelp
            </Chip>
            <Chip active={filter === 'google'} onClick={() => setFilter('google')} className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100">
              {data.totals.google} Google
            </Chip>
            <Chip
              active={filter === 'manquante'}
              onClick={() => setFilter('manquante')}
              className={cn(
                'font-medium',
                data.totals.manquante > 0 ? 'bg-red-50 text-red-700 hover:bg-red-100' : 'bg-emerald-50 text-emerald-700'
              )}
            >
              {data.totals.manquante} manquants
            </Chip>
            <span className="ml-1 text-gray-400">Gmail :</span>
            <Chip
              active={filter === 'mx-refusee'}
              onClick={() => setFilter('mx-refusee')}
              className={cn(
                'font-medium',
                data.totals.mxRefused > 0 ? 'bg-red-50 text-red-700 hover:bg-red-100' : 'bg-emerald-50 text-emerald-700'
              )}
            >
              {data.totals.mxRefused} refusés
            </Chip>
            <Chip
              active={filter === 'mx-a-confirmer'}
              onClick={() => setFilter('mx-a-confirmer')}
              className={
                data.totals.mxToConfirm > 0 ? 'bg-amber-50 text-amber-700 hover:bg-amber-100' : 'bg-emerald-50 text-emerald-700'
              }
            >
              {data.totals.mxToConfirm} à confirmer
            </Chip>
            <Chip active={filter === 'mx-ok'} onClick={() => setFilter('mx-ok')} className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100">
              {data.totals.mxOk} acceptés
            </Chip>
            {data.totals.erreur > 0 && (
              <Chip active={filter === 'erreur'} onClick={() => setFilter('erreur')} className="bg-amber-50 text-amber-700 hover:bg-amber-100">
                {data.totals.erreur} en erreur
              </Chip>
            )}
            <label className="ml-auto flex items-center gap-1 text-gray-600">
              <input type="checkbox" checked={hideDisabled} onChange={(e) => setHideDisabled(e.target.checked)} />
              Masquer les comptes ONELA désactivés
            </label>
          </div>

          {data.warnings.map((w) => (
            <p key={w} className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
              {w}
            </p>
          ))}

          <div className="max-h-96 overflow-auto rounded border border-gray-100">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-gray-50 text-gray-500">
                <tr>
                  <th className="px-2 py-1 font-medium">Objet ONELA</th>
                  <th className="px-2 py-1 font-medium">Adresses @onela.com</th>
                  <th className="px-2 py-1 font-medium">Statut</th>
                  <th className="px-2 py-1 font-medium">Gmail après bascule</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 1000).map((r) => (
                  <tr key={r.addresses[0]} className="border-t border-gray-100 align-top">
                    <td className="px-2 py-1 text-gray-800">
                      {r.sourceName}
                      <span className="block text-gray-400">
                        {KIND_LABEL[r.sourceKind]}
                        {r.sourceEnabled === false && ' · compte désactivé'}
                      </span>
                    </td>
                    <td className="px-2 py-1 font-mono text-gray-700">
                      {r.addresses.map((a) => (
                        <span key={a} className="block">
                          {a}
                        </span>
                      ))}
                    </td>
                    <td className={cn('px-2 py-1', STATUS_CLS[r.status])}>
                      {STATUS_LABEL[r.status]}
                      {r.target && <span className="block font-mono text-gray-500">{r.target}</span>}
                      {r.detail && <span className="block text-gray-400">{r.detail}</span>}
                    </td>
                    <td className={cn('px-2 py-1', MX_CLS[r.mx])}>
                      {MX_LABEL[r.mx]}
                      {r.mxRefused.length > 0 && (
                        <span className="block font-mono text-red-600">{r.mxRefused.join(' ')}</span>
                      )}
                      {r.mx !== 'refusee' && r.mxTarget && <span className="block font-mono text-gray-500">{r.mxTarget}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length === 0 && <p className="p-3 text-xs text-gray-500">Aucune ligne.</p>}
            {shown.length > 1000 && <p className="p-2 text-xs text-gray-500">1 000 premières lignes affichées : export CSV pour le reste.</p>}
          </div>
        </div>
      )}
    </section>
  )
}
