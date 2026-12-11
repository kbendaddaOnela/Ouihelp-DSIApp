// Éléments d'interface communs aux écrans du module (listes et groupes Entra).
import { useEffect, useState, type ReactNode } from 'react'
import { X, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react'
import type { DistributionListActionResult, DistributionListGoogleGroup } from '@dsi-app/shared'
import { useGoogleGroupSearch } from './hooks'

export const inputCls =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500'
export const btnCls =
  'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50'

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/30 p-4 pt-16" onMouseDown={onClose}>
      <div className={`w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-lg bg-white shadow-xl`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
          <button onClick={onClose} className="rounded p-1 text-gray-400 hover:bg-gray-100">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 p-4 text-sm">{children}</div>
      </div>
    </div>
  )
}

// ── Compte rendu d'une action ────────────────────────────────────────────────
export function ActionResult({ result }: { result: DistributionListActionResult }) {
  const touchedMembers = result.membersAdded + result.membersAlreadyPresent + result.membersSkipped.length > 0
  return (
    <div className="space-y-2 rounded-md border border-green-200 bg-green-50/50 p-3 text-xs text-gray-700">
      <p className="flex items-center gap-1.5 font-medium text-green-800">
        <CheckCircle2 className="h-4 w-4" />
        {result.created ? 'Groupe créé' : 'Terminé'} : <span className="font-mono">{result.groupEmail}</span>
      </p>
      {(result.aliasesAdded.length > 0 || result.aliasesAlreadyPresent.length > 0) && (
        <p>
          Alias ajoutés : {result.aliasesAdded.length ? <span className="font-mono">{result.aliasesAdded.join(', ')}</span> : 'aucun'}
          {result.aliasesAlreadyPresent.length > 0 && (
            <span className="text-gray-500"> · déjà présents : {result.aliasesAlreadyPresent.join(', ')}</span>
          )}
        </p>
      )}
      {touchedMembers && (
        <p>
          Membres : {result.membersAdded} ajouté(s), {result.membersAlreadyPresent} déjà présent(s),{' '}
          {result.membersSkipped.length} non ajouté(s)
        </p>
      )}
      {result.membersSkipped.length > 0 && (
        <ul className="max-h-40 overflow-y-auto rounded border border-orange-200 bg-white px-2 py-1">
          {result.membersSkipped.map((s) => (
            <li key={s.email} className="py-0.5">
              <span className="font-mono">{s.email}</span> <span className="text-orange-700">— {s.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {result.warnings.map((w) => (
        <p key={w} className="flex gap-1.5 text-orange-700">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {w}
        </p>
      ))}
    </div>
  )
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null
  return <p className="whitespace-pre-line rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">{(error as Error).message}</p>
}

export function GoogleGroupPicker({ onSelect }: { onSelect: (g: DistributionListGoogleGroup) => void }) {
  const [input, setInput] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(input.trim()), 300)
    return () => clearTimeout(t)
  }, [input])
  const { data, isFetching } = useGoogleGroupSearch(debounced)
  return (
    <div>
      <div className="relative">
        <input className={inputCls} placeholder="Chercher un groupe Google (nom ou adresse)…" value={input} onChange={(e) => setInput(e.target.value)} />
        {isFetching && <Loader2 className="absolute right-2 top-2.5 h-4 w-4 animate-spin text-gray-400" />}
      </div>
      {debounced.length >= 2 && data && (
        <ul className="mt-1 max-h-48 divide-y divide-gray-100 overflow-y-auto rounded-md border border-gray-200">
          {data.groups.length === 0 ? (
            <li className="px-3 py-2 text-xs text-gray-400">Aucun groupe</li>
          ) : (
            data.groups.map((g) => (
              <li key={g.email}>
                <button type="button" onClick={() => onSelect(g)} className="block w-full px-3 py-1.5 text-left text-xs hover:bg-primary-50">
                  <span className="font-medium text-gray-800">{g.name}</span> <span className="font-mono text-gray-500">{g.email}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
