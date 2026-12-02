import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Confirmation d'une action irréversible : le bouton ne s'active qu'une fois le mot attendu
 * (le nom du domaine) tapé à la main.
 */
export function TypedConfirm({
  expected,
  label,
  pending,
  disabled,
  onConfirm,
  children,
}: {
  expected: string
  label: string
  pending: boolean
  disabled?: boolean
  onConfirm: (typed: string) => void
  children?: ReactNode
}) {
  const [typed, setTyped] = useState('')
  const ok = typed.trim().toLowerCase() === expected.toLowerCase()
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50/50 p-3">
      {children}
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={`Taper ${expected} pour confirmer`}
          className="w-64 rounded-md border border-gray-300 px-2.5 py-1.5 font-mono text-xs focus:border-red-400 focus:outline-none"
          disabled={disabled || pending}
          autoComplete="off"
          spellCheck={false}
        />
        <button
          onClick={() => {
            onConfirm(typed.trim())
            setTyped('')
          }}
          disabled={!ok || disabled || pending}
          className={cn(
            'flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium text-white',
            'bg-red-600 hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40'
          )}
        >
          {pending && <Loader2 className="h-3 w-3 animate-spin" />}
          {label}
        </button>
      </div>
    </div>
  )
}
