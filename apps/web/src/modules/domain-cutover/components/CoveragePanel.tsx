import { Download, Globe, Loader2, Play } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { DomainCoverage, DomainCoverageRow } from '@dsi-app/shared'
import { useCoverage } from '../hooks'

/**
 * Toute adresse @onela.com du tenant ONELA doit exister chez Google (compte, alias ou groupe)
 * AVANT de pointer le MX sur Google, sinon l'expéditeur reçoit un rejet. Contrôle à la demande : il interroge Google pour chaque adresse.
 */
const STATUS_LABEL: Record<DomainCoverageRow['status'], string> = {
  compte: 'Compte',
  alias: 'Alias',
  groupe: 'Groupe',
  manquante: 'Manquante',
  erreur: 'Erreur',
}

const KIND_LABEL: Record<DomainCoverageRow['sourceKind'], string> = {
  user: 'Utilisateur / BAL',
  group: 'Groupe',
  contact: 'Contact',
}

function downloadCsv(data: DomainCoverage) {
  // Anti-formule Excel : une cellule qui commence par = + - @ est préfixée d'une apostrophe
  const esc = (v: string | number | boolean | null) => {
    let s = String(v ?? '')
    if (/^[=+\-@]/.test(s)) s = `'${s}`
    return `"${s.replace(/"/g, '""')}"`
  }
  const header = [
    'Adresse',
    'Statut Google',
    'Cible Google',
    'Rôle',
    'Objet ONELA',
    'Nom',
    'UPN ONELA',
    'Compte ONELA actif',
    'Détail',
  ]
  const lines = [
    header.join(';'),
    ...data.rows.map((r) =>
      [
        esc(r.address),
        esc(STATUS_LABEL[r.status]),
        esc(r.googleTarget),
        esc(r.role),
        esc(KIND_LABEL[r.sourceKind]),
        esc(r.sourceName),
        esc(r.sourceUpn),
        esc(r.sourceEnabled === null ? '' : r.sourceEnabled ? 'oui' : 'non'),
        esc(r.detail),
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

export function CoveragePanel() {
  const check = useCoverage()
  const data = check.data
  const toFix = data?.rows.filter((r) => r.status === 'manquante' || r.status === 'erreur') ?? []

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold text-gray-900">Adresses couvertes chez Google</h2>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <button
              onClick={() => downloadCsv(data)}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-gray-100"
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
        Lit toutes les adresses @onela.com du tenant ONELA (principales et secondaires) et cherche chacune chez Google.
        Une adresse « manquante » sera rejetée dès que le MX pointera sur Google. Compter une à deux minutes.
      </p>

      {check.isError && (
        <p className="mt-3 rounded bg-red-50 px-2 py-1 text-xs text-red-700">
          {check.error instanceof Error ? check.error.message : 'Contrôle impossible'}
        </p>
      )}

      {data && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-700">{data.totals.total} adresses</span>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">
              {data.totals.compte + data.totals.alias + data.totals.groupe} couvertes
            </span>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 font-medium',
                data.totals.manquante > 0 ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'
              )}
            >
              {data.totals.manquante} manquantes
            </span>
            {data.totals.erreur > 0 && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">{data.totals.erreur} en erreur</span>
            )}
          </div>

          {data.warnings.map((w) => (
            <p key={w} className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
              {w}
            </p>
          ))}

          {toFix.length > 0 && (
            <div className="max-h-64 overflow-auto rounded border border-gray-100">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-gray-50 text-gray-500">
                  <tr>
                    <th className="px-2 py-1 font-medium">Adresse</th>
                    <th className="px-2 py-1 font-medium">Objet ONELA</th>
                    <th className="px-2 py-1 font-medium">Statut</th>
                  </tr>
                </thead>
                <tbody>
                  {toFix.map((r) => (
                    <tr key={r.address} className="border-t border-gray-100">
                      <td className="px-2 py-1 font-mono text-gray-800">{r.address}</td>
                      <td className="px-2 py-1 text-gray-600">
                        {r.sourceName}
                        <span className="text-gray-400">
                          {' · '}
                          {KIND_LABEL[r.sourceKind]}
                          {r.role === 'secondaire' && ' · adresse secondaire'}
                          {r.sourceEnabled === false && ' · compte désactivé'}
                        </span>
                      </td>
                      <td className={cn('px-2 py-1', r.status === 'manquante' ? 'text-red-700' : 'text-amber-700')}>
                        {STATUS_LABEL[r.status]}
                        {r.detail && <span className="block text-gray-400">{r.detail}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
