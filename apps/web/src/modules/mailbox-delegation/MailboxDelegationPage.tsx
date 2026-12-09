import { useEffect, useState } from 'react'
import { MailOpen, Info, X, Loader2, Users, History, Inbox, RefreshCw } from 'lucide-react'
import type { MailboxDelegationGoogleUser, MailboxDelegationDetail } from '@dsi-app/shared'
import { usePermission } from '@/hooks/usePermission'
import { Spinner } from '@/components/ui/spinner'
import { useConfirm } from '@/components/ui/ConfirmDialog'
import {
  useMailboxSearch,
  useMailboxDetail,
  useDelegatedMailboxes,
  useMailboxDelegationHistory,
  useAddMailboxDelegate,
  useRemoveMailboxDelegate,
} from './hooks'

const inputCls =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500'

const STATUS_LABELS: Record<string, string> = {
  accepted: 'actif',
  pending: 'en attente',
  rejected: 'refusé',
  expired: 'expiré',
}

function StatusBadge({ status }: { status: string | null }) {
  if (!status) return null
  const ok = status === 'accepted'
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${ok ? 'bg-green-50 text-green-700' : 'bg-orange-50 text-orange-700'}`}
    >
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}

// ── Autocomplétion annuaire Google ───────────────────────────────────────────
function GoogleUserPicker({
  placeholder,
  excludeEmails = [],
  onSelect,
}: {
  placeholder: string
  excludeEmails?: string[]
  onSelect: (u: MailboxDelegationGoogleUser) => void
}) {
  const [input, setInput] = useState('')
  const [debounced, setDebounced] = useState('')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(input.trim()), 300)
    return () => clearTimeout(t)
  }, [input])

  const excluded = new Set(excludeEmails.map((e) => e.toLowerCase()))
  const { data, isFetching, error } = useMailboxSearch(debounced)
  const users = (data?.users ?? []).filter((u) => !excluded.has(u.primaryEmail.toLowerCase()))

  return (
    <div className="relative">
      <input
        className={inputCls}
        placeholder={placeholder}
        value={input}
        onChange={(e) => {
          setInput(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        autoComplete="off"
      />
      {isFetching && <Loader2 className="absolute right-2 top-2.5 h-4 w-4 animate-spin text-gray-400" />}
      {open && debounced.length >= 2 && (data || error) && (
        <div className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-gray-200 bg-white shadow-lg">
          {error ? (
            <div className="px-3 py-2 text-xs text-red-600">{(error as Error).message}</div>
          ) : users.length === 0 ? (
            <div className="px-3 py-2 text-xs text-gray-400">Aucun résultat dans Google</div>
          ) : (
            users.map((u) => (
              <button
                key={u.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSelect(u)
                  setOpen(false)
                  setInput('')
                }}
                className="block w-full px-3 py-2 text-left hover:bg-primary-50"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-gray-800">
                  {u.displayName}
                  {u.suspended && (
                    <span className="rounded bg-red-50 px-1.5 text-[10px] font-medium text-red-600">suspendu</span>
                  )}
                </div>
                <div className="truncate text-xs text-gray-400">
                  {u.primaryEmail} · {u.orgUnitPath}
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

// ── Boîte sélectionnée : délégations en place + ajout ───────────────────────
function MailboxPanel({
  detail,
  canWrite,
  onClear,
  onRefresh,
  refreshing,
}: {
  detail: MailboxDelegationDetail
  canWrite: boolean
  onClear: () => void
  onRefresh: () => void
  refreshing: boolean
}) {
  const { mailbox, delegates, delegatesError } = detail
  const add = useAddMailboxDelegate()
  const remove = useRemoveMailboxDelegate()
  const { confirm } = useConfirm()

  const onSelect = async (u: MailboxDelegationGoogleUser) => {
    const res = await confirm({
      title: 'Ajouter une délégation ?',
      message: (
        <>
          <b>{u.displayName}</b> ({u.primaryEmail}) pourra lire, répondre et envoyer depuis la boîte{' '}
          <b>{mailbox.primaryEmail}</b>.
        </>
      ),
      confirmLabel: 'Déléguer',
    })
    if (!res.confirmed) return
    add.mutate({ email: mailbox.primaryEmail, delegateEmail: u.primaryEmail })
  }

  const canAdd = canWrite && !delegatesError && !mailbox.suspended

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold text-gray-900">{mailbox.displayName}</h2>
            {mailbox.suspended && (
              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-600">suspendu</span>
            )}
          </div>
          <p className="truncate font-mono text-xs text-gray-500">{mailbox.primaryEmail}</p>
          <p className="mt-0.5 truncate text-[11px] text-gray-400">
            {mailbox.orgUnitPath}
            {mailbox.aliases.length > 0 && <> · alias : {mailbox.aliases.join(', ')}</>}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <button
            onClick={onRefresh}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            title="Relire dans Gmail"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={onClear}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            title="Changer de boîte"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <h3 className="mb-2 mt-4 flex items-center gap-2 text-sm font-semibold text-gray-800">
        <Users className="h-4 w-4 text-primary-600" /> Délégations actives
        {!delegatesError && <span className="text-xs font-normal text-gray-400">({delegates.length})</span>}
      </h3>

      {delegatesError ? (
        <p className="mb-3 text-xs text-orange-600">{delegatesError}</p>
      ) : delegates.length === 0 ? (
        <p className="mb-3 rounded border border-dashed border-gray-200 py-4 text-center text-xs text-gray-400">
          Aucune délégation sur cette boîte.
        </p>
      ) : (
        <ul className="mb-3 divide-y divide-gray-100 rounded border border-gray-200">
          {delegates.map((d) => (
            <li key={d.delegateEmail} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium text-gray-800">{d.displayName ?? d.delegateEmail}</span>
                  <StatusBadge status={d.verificationStatus} />
                </div>
                {d.displayName && <div className="truncate font-mono text-[11px] text-gray-400">{d.delegateEmail}</div>}
              </div>
              {canWrite && (
                <button
                  onClick={async () => {
                    const res = await confirm({
                      title: `Retirer l’accès de ${d.displayName ?? d.delegateEmail} ?`,
                      message: `Ce compte ne pourra plus ouvrir la boîte ${mailbox.primaryEmail}.`,
                      confirmLabel: 'Retirer',
                      tone: 'danger',
                    })
                    if (res.confirmed) remove.mutate({ email: mailbox.primaryEmail, delegate: d.delegateEmail })
                  }}
                  disabled={remove.isPending}
                  className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-gray-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" /> Retirer
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canAdd && (
        <div className="space-y-1">
          <label className="block text-xs font-medium text-gray-600">Ajouter une délégation</label>
          <GoogleUserPicker
            placeholder="Nom ou adresse Google du délégué…"
            excludeEmails={[mailbox.primaryEmail, ...delegates.map((d) => d.delegateEmail)]}
            onSelect={onSelect}
          />
          {add.isPending && (
            <p className="flex items-center gap-1.5 text-xs text-gray-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Ajout de la délégation…
            </p>
          )}
        </div>
      )}
      {canWrite && mailbox.suspended && (
        <p className="text-xs text-orange-600">
          Compte suspendu : Gmail n’autorise pas l’ajout de délégation. Réactivez-le dans la console Google.
        </p>
      )}
      {add.error && <p className="mt-2 text-xs text-red-600">{(add.error as Error).message}</p>}
      {remove.error && <p className="mt-2 text-xs text-red-600">{(remove.error as Error).message}</p>}
      {add.isSuccess && !add.isPending && (
        <p className="mt-2 text-xs text-green-700">
          {add.data.created ? 'Délégation ajoutée' : 'Délégation déjà en place'} pour {add.data.delegateEmail}.
          La boîte peut mettre jusqu’à quelques heures à apparaître chez le délégué.
        </p>
      )}
    </section>
  )
}

// ── Boîtes déléguées depuis l'app ────────────────────────────────────────────
function DelegatedMailboxes({ onOpen }: { onOpen: (email: string) => void }) {
  const { data, isLoading } = useDelegatedMailboxes()
  return (
    <div className="space-y-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-700">
        <Inbox className="h-4 w-4" /> Boîtes déléguées depuis l’app
      </h2>
      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : !data || data.mailboxes.length === 0 ? (
        <p className="rounded-lg border border-dashed border-gray-200 py-8 text-center text-sm text-gray-400">
          Aucune délégation active créée depuis l’app.
        </p>
      ) : (
        <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {data.mailboxes.map((mb) => (
            <button
              key={mb.email}
              onClick={() => onOpen(mb.email)}
              className="block w-full p-3 text-left hover:bg-gray-50"
              title="Ouvrir la boîte"
            >
              <div className="flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-sm font-medium text-gray-800">{mb.displayName ?? mb.email}</span>
                  {mb.displayName && <span className="ml-2 font-mono text-[11px] text-gray-400">{mb.email}</span>}
                </div>
                <span className="shrink-0 text-xs text-gray-400">
                  {mb.delegates.length} délégué{mb.delegates.length > 1 ? 's' : ''}
                </span>
              </div>
              {mb.error && <p className="mt-1 text-[11px] text-orange-600">{mb.error}</p>}
              <div className="mt-1 flex flex-wrap gap-1">
                {mb.delegates.map((d) => (
                  <span key={d.delegateEmail} className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-600">
                    {d.delegateEmail}
                  </span>
                ))}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Journal ──────────────────────────────────────────────────────────────────
function HistoryList() {
  const { data, isLoading } = useMailboxDelegationHistory()
  return (
    <div className="space-y-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-700">
        <History className="h-4 w-4" /> Journal des actions
      </h2>
      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : !data || data.actions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-gray-200 py-8 text-center text-sm text-gray-400">
          Aucune action pour l’instant.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 text-left text-gray-500">
              <tr>
                <th className="px-3 py-2 font-medium">Date</th>
                <th className="px-3 py-2 font-medium">Boîte</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Délégué</th>
                <th className="px-3 py-2 font-medium">Par</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.actions.map((a) => (
                <tr key={a.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-gray-500">
                    {new Date(a.createdAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-gray-800">{a.mailboxDisplayName ?? a.mailboxEmail}</div>
                    {a.mailboxDisplayName && <div className="font-mono text-[11px] text-gray-400">{a.mailboxEmail}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className={a.status === 'success' ? 'text-green-700' : 'text-red-600'}>
                      {a.action === 'add_delegate' ? 'Ajout' : 'Retrait'} {a.status === 'success' ? '✓' : '✗'}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-gray-600">
                    <span className="font-mono">{a.delegateEmail}</span>
                    {a.errorDetails && <div className="mt-0.5 break-all text-[11px] text-red-600">{a.errorDetails}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-gray-500">{a.initiatedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default function MailboxDelegationPage() {
  const canWrite = usePermission('mailbox-delegation:write')
  const [selected, setSelected] = useState<string | null>(null)
  const { data: detail, isLoading, isFetching, error, refetch } = useMailboxDetail(selected)

  return (
    <div className="mx-auto max-w-5xl space-y-6 py-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50">
          <MailOpen className="h-5 w-5 text-primary-600" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Délégation des boîtes mails</h1>
          <p className="text-sm text-gray-500">Voir et gérer qui a accès à une boîte Gmail</p>
        </div>
      </div>

      <div className="flex gap-2 rounded-lg border border-blue-100 bg-blue-50/50 p-3 text-xs text-blue-900">
        <Info className="h-4 w-4 shrink-0 text-blue-500" />
        <p>
          Le délégué retrouve la boîte dans le sélecteur de compte de son Gmail (menu avatar) : lecture, réponse
          et envoi, sans mot de passe. Les délégations affichées sont relues en direct dans Gmail, y compris
          celles posées depuis la console Google ou un autre module.
        </p>
      </div>

      {!selected ? (
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <label className="mb-1 block text-sm font-medium text-gray-700">Boîte mail</label>
          <GoogleUserPicker placeholder="Nom, prénom ou adresse Google…" onSelect={(u) => setSelected(u.primaryEmail)} />
        </div>
      ) : isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : error || !detail ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {(error as Error | null)?.message ?? 'Boîte introuvable'}
          <button onClick={() => setSelected(null)} className="ml-3 underline">
            Changer de boîte
          </button>
        </div>
      ) : (
        <MailboxPanel
          key={selected}
          detail={detail}
          canWrite={canWrite}
          onClear={() => setSelected(null)}
          onRefresh={() => void refetch()}
          refreshing={isFetching}
        />
      )}

      <DelegatedMailboxes
        onOpen={(email) => {
          setSelected(email)
          window.scrollTo({ top: 0, behavior: 'smooth' })
        }}
      />

      <HistoryList />
    </div>
  )
}
