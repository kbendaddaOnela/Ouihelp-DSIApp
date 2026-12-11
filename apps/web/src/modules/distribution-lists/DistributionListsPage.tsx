import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ListTree,
  Info,
  RefreshCw,
  Search,
  ChevronDown,
  ChevronRight,
  Plus,
  Link2,
  UserPlus,
  X,
  Loader2,
  History,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react'
import type {
  DistributionListSummary,
  DistributionListFeed,
  DistributionListGoogleStatus,
  DistributionListActionResult,
  DistributionListGoogleGroup,
  DistributionListDynamicGroup,
  DistributionListMembersResponse,
} from '@dsi-app/shared'
import { usePermission } from '@/hooks/usePermission'
import { Spinner } from '@/components/ui/spinner'
import { useConfirm } from '@/components/ui/ConfirmDialog'
import { fmtDateTime } from '@/lib/format'
import {
  useDistributionLists,
  useRefreshDistributionLists,
  useDistributionListMembers,
  useGoogleGroupSearch,
  useDistributionHistory,
  useCreateDistributionGroup,
  useLinkDistributionGroup,
  useCopyDistributionMembers,
} from './hooks'

const inputCls =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500'
const btnCls =
  'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50'

const FEED_LABELS: Record<DistributionListFeed, { label: string; cls: string }> = {
  'groupe-dynamique': { label: 'Groupe dynamique', cls: 'bg-indigo-50 text-indigo-700' },
  dynamique: { label: 'Liste dynamique Exchange', cls: 'bg-purple-50 text-purple-700' },
  directs: { label: 'Membres directs', cls: 'bg-blue-50 text-blue-700' },
  groupes: { label: 'Groupes imbriqués', cls: 'bg-amber-50 text-amber-700' },
  mixte: { label: 'Directs + groupes', cls: 'bg-amber-50 text-amber-700' },
  vide: { label: 'Vide', cls: 'bg-gray-100 text-gray-500' },
  inconnu: { label: 'Membres non lus', cls: 'bg-red-50 text-red-600' },
}

const GOOGLE_LABELS: Record<DistributionListGoogleStatus, { label: string; cls: string }> = {
  migree: { label: 'Migrée', cls: 'bg-green-50 text-green-700' },
  'sans-alias': { label: 'Alias à poser', cls: 'bg-orange-50 text-orange-700' },
  absente: { label: 'À créer', cls: 'bg-red-50 text-red-600' },
}

const MATCHED_BY: Record<string, string> = {
  'groupe-dynamique': 'groupe synchronisé depuis Ouihelp',
  adresse: 'porte une adresse de la liste',
  'partie-locale': 'même partie locale',
  nom: 'même nom',
}

function Pill({ cls, children }: { cls: string; children: ReactNode }) {
  return <span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ${cls}`}>{children}</span>
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/30 p-4 pt-16" onMouseDown={onClose}>
      <div className="w-full max-w-lg rounded-lg bg-white shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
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
function ActionResult({ result }: { result: DistributionListActionResult }) {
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

function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null
  return <p className="whitespace-pre-line rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">{(error as Error).message}</p>
}

// ── Création d'un groupe Google ──────────────────────────────────────────────
function CreateDialog({ list, googleDomain, onClose }: { list: DistributionListSummary; googleDomain: string; onClose: () => void }) {
  const create = useCreateDistributionGroup()
  const local = list.primarySmtpAddress.split('@')[0]
  const [groupEmail, setGroupEmail] = useState(`${local}@${googleDomain}`)
  const [name, setName] = useState(list.displayName)
  const [description, setDescription] = useState('')
  const [copyMembers, setCopyMembers] = useState(list.feed !== 'dynamique' && list.feed !== 'vide')
  const aliases = list.onelaAddresses.filter((a) => a !== groupEmail.trim().toLowerCase())

  return (
    <Modal title={`Créer le groupe Google de « ${list.displayName} »`} onClose={onClose}>
      {create.data ? (
        <>
          <ActionResult result={create.data} />
          <div className="flex justify-end">
            <button onClick={onClose} className="rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700">
              Fermer
            </button>
          </div>
        </>
      ) : (
        <>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">Adresse du groupe Google</label>
            <input className={`${inputCls} font-mono`} value={groupEmail} onChange={(e) => setGroupEmail(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">Nom</label>
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">Description (facultatif)</label>
            <input
              className={inputCls}
              placeholder={`Liste de diffusion ONELA migrée (${list.primarySmtpAddress})`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="rounded-md bg-gray-50 p-2 text-xs text-gray-600">
            <p>
              Alias ajoutés :{' '}
              {aliases.length ? <span className="font-mono">{aliases.join(', ')}</span> : <i>aucun (déjà l’adresse du groupe)</i>}
            </p>
            <p className="mt-1">
              Qui peut écrire :{' '}
              {list.acceptsExternalSenders ? 'tout le monde, y compris l’extérieur' : 'les adresses de l’organisation seulement'} (comme
              dans Exchange)
              {list.hiddenFromAddressLists && ' · masqué de l’annuaire'}
            </p>
          </div>
          <label className="flex items-start gap-2 text-xs text-gray-700">
            <input type="checkbox" className="mt-0.5" checked={copyMembers} onChange={(e) => setCopyMembers(e.target.checked)} />
            <span>
              Recopier les membres trouvés chez Google
              {list.feed === 'dynamique' && (
                <span className="block text-orange-700">
                  Liste dynamique : seul l’instantané des membres actuels est copié, le groupe ne suivra pas le filtre.
                </span>
              )}
            </span>
          </label>
          <ErrorBox error={create.error} />
          <div className="flex justify-end gap-2">
            <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100">
              Annuler
            </button>
            <button
              disabled={create.isPending || !groupEmail.trim() || !name.trim()}
              onClick={() =>
                create.mutate({ listId: list.id, groupEmail: groupEmail.trim(), name: name.trim(), description, copyMembers })
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700 disabled:opacity-50"
            >
              {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Créer le groupe
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}

// ── Association à un groupe existant (pose des alias) ───────────────────────
function GoogleGroupPicker({ onSelect }: { onSelect: (g: DistributionListGoogleGroup) => void }) {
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

function LinkDialog({ list, onClose }: { list: DistributionListSummary; onClose: () => void }) {
  const link = useLinkDistributionGroup()
  const [group, setGroup] = useState<DistributionListGoogleGroup | null>(list.google.group)
  const [applySendSettings, setApplySendSettings] = useState(true)
  const carried = new Set(group ? [group.email, ...group.aliases] : [])
  const missing = list.onelaAddresses.filter((a) => !carried.has(a))

  return (
    <Modal title={`Associer « ${list.displayName} » à un groupe Google`} onClose={onClose}>
      {link.data ? (
        <>
          <ActionResult result={link.data} />
          <div className="flex justify-end">
            <button onClick={onClose} className="rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700">
              Fermer
            </button>
          </div>
        </>
      ) : (
        <>
          {group ? (
            <div className="flex items-start justify-between gap-2 rounded-md border border-gray-200 p-2 text-xs">
              <div className="min-w-0">
                <div className="font-medium text-gray-800">{group.name}</div>
                <div className="font-mono text-gray-500">{group.email}</div>
                {group.aliases.length > 0 && <div className="text-gray-400">alias : {group.aliases.join(', ')}</div>}
              </div>
              <button onClick={() => setGroup(null)} className="shrink-0 text-primary-600 hover:underline">
                Changer
              </button>
            </div>
          ) : (
            <GoogleGroupPicker onSelect={setGroup} />
          )}
          {group && (
            <p className="rounded-md bg-gray-50 p-2 text-xs text-gray-600">
              Alias à ajouter :{' '}
              {missing.length ? <span className="font-mono">{missing.join(', ')}</span> : <i>aucun, le groupe porte déjà toutes les adresses</i>}
            </p>
          )}
          <label className="flex items-start gap-2 text-xs text-gray-700">
            <input type="checkbox" className="mt-0.5" checked={applySendSettings} onChange={(e) => setApplySendSettings(e.target.checked)} />
            <span>
              Aligner « qui peut écrire » sur la liste Exchange (
              {list.acceptsExternalSenders ? 'tout le monde, y compris l’extérieur' : 'adresses de l’organisation seulement'})
            </span>
          </label>
          <ErrorBox error={link.error} />
          <div className="flex justify-end gap-2">
            <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100">
              Annuler
            </button>
            <button
              disabled={!group || link.isPending || (missing.length === 0 && !applySendSettings)}
              onClick={() => group && link.mutate({ listId: list.id, groupEmail: group.email, applySendSettings })}
              className="inline-flex items-center gap-1.5 rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700 disabled:opacity-50"
            >
              {link.isPending && <Loader2 className="h-4 w-4 animate-spin" />} {missing.length ? 'Ajouter les alias' : 'Appliquer'}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}

function CopyMembersDialog({ list, onClose }: { list: DistributionListSummary; onClose: () => void }) {
  const copy = useCopyDistributionMembers()
  const group = list.google.group!
  return (
    <Modal title={`Copier les membres de « ${list.displayName} »`} onClose={onClose}>
      {copy.data ? (
        <ActionResult result={copy.data} />
      ) : (
        <>
          <p className="text-xs text-gray-600">
            Les membres de la liste ONELA retrouvés chez Google sont ajoutés au groupe <span className="font-mono">{group.email}</span>.
            Les membres déjà présents restent tels quels, rien n’est retiré.
            {list.feed === 'dynamique' && (
              <span className="mt-1 block text-orange-700">
                Liste dynamique : c’est un instantané, le groupe Google ne suivra pas le filtre Exchange.
              </span>
            )}
          </p>
          <ErrorBox error={copy.error} />
        </>
      )}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100">
          {copy.data ? 'Fermer' : 'Annuler'}
        </button>
        {!copy.data && (
          <button
            disabled={copy.isPending}
            onClick={() => copy.mutate({ listId: list.id, groupEmail: group.email })}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {copy.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Copier les membres
          </button>
        )}
      </div>
    </Modal>
  )
}

// ── Écarts groupe dynamique / liste ──────────────────────────────────────────
function RefList({ title, items, cls }: { title: string; items: { displayName: string; email: string | null }[]; cls: string }) {
  return (
    <div className="min-w-0 flex-1 rounded border border-gray-200 bg-white">
      <div className={`border-b border-gray-100 px-2 py-1 font-medium ${cls}`}>
        {title} ({items.length})
      </div>
      {items.length === 0 ? (
        <p className="px-2 py-1 text-gray-400">Aucun</p>
      ) : (
        <ul className="max-h-48 overflow-y-auto px-2 py-1">
          {items.map((m, i) => (
            <li key={`${m.email ?? m.displayName}-${i}`} className="truncate py-0.5">
              {m.displayName} {m.email && <span className="font-mono text-[11px] text-gray-400">{m.email}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ComparisonView({ comparison }: { comparison: NonNullable<DistributionListMembersResponse['comparison']> }) {
  const groupName = `${comparison.groupName} (${comparison.comparedWith === 'onela' ? 'ONELA' : 'Ouihelp'})`
  if (comparison.error) return <p className="text-red-600">Comparaison impossible : {comparison.error}</p>
  const aligned = comparison.onlyInGroup.length === 0 && comparison.onlyInList.length === 0
  return (
    <div className="space-y-1">
      <p className="font-medium text-gray-700">
        Membres du groupe {groupName} vs membres affectés à la liste : {comparison.both} en commun
        {aligned && <span className="ml-1 text-green-700">✓ identiques</span>}
      </p>
      {!aligned && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <RefList title="Dans le groupe, absents de la liste" items={comparison.onlyInGroup} cls="text-orange-700" />
          <RefList title="Dans la liste, hors du groupe" items={comparison.onlyInList} cls="text-orange-700" />
        </div>
      )}
    </div>
  )
}

// ── Détail d'une liste : membres et correspondances Google ──────────────────
function MembersPanel({ list }: { list: DistributionListSummary }) {
  const { data, isLoading, error } = useDistributionListMembers(list.id)
  const inGroup = new Set(data?.googleMembers ?? [])

  return (
    <div className="space-y-2 bg-gray-50/60 px-4 py-3 text-xs">
      {list.recipientFilter && (
        <div>
          <span className="font-medium text-gray-700">Filtre Exchange : </span>
          <code className="break-all rounded bg-white px-1 py-0.5 text-[11px] text-purple-800">{list.recipientFilter}</code>
        </div>
      )}
      {list.managedBy.length > 0 && (
        <p className="text-gray-500">Propriétaires Exchange : {list.managedBy.join(', ')}</p>
      )}
      {list.dynamicGroup?.onela?.membershipRule && (
        <div>
          <span className="font-medium text-gray-700">Règle de {list.dynamicGroup.onela.name} : </span>
          <code className="break-all rounded bg-white px-1 py-0.5 text-[11px] text-indigo-800">{list.dynamicGroup.onela.membershipRule}</code>
        </div>
      )}
      {list.dynamicGroup?.ouihelp.found?.membershipRule && (
        <div>
          <span className="font-medium text-gray-700">Règle de {list.dynamicGroup.ouihelp.found.displayName} (Ouihelp) : </span>
          <code className="break-all rounded bg-white px-1 py-0.5 text-[11px] text-indigo-800">
            {list.dynamicGroup.ouihelp.found.membershipRule}
          </code>
        </div>
      )}
      {data?.comparison && <ComparisonView comparison={data.comparison} />}
      {isLoading ? (
        <div className="flex items-center gap-2 py-2 text-gray-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Lecture des membres…
        </div>
      ) : error || data?.error ? (
        <p className="text-red-600">{(error as Error | null)?.message ?? data?.error}</p>
      ) : data && data.members.length === 0 ? (
        <p className="text-gray-400">Aucun membre.</p>
      ) : data ? (
        <>
          {data.dynamicSnapshot && <p className="text-purple-700">Membres actuels calculés par Exchange d’après le filtre.</p>}
          <table className="w-full rounded border border-gray-200 bg-white">
            <thead className="bg-gray-50 text-left text-gray-500">
              <tr>
                <th className="px-2 py-1 font-medium">Membre ONELA</th>
                <th className="px-2 py-1 font-medium">Type</th>
                <th className="px-2 py-1 font-medium">Chez Google</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.members.map((m, i) => (
                <tr key={`${m.email ?? m.displayName}-${i}`}>
                  <td className="px-2 py-1">
                    <div className="text-gray-800">{m.displayName}</div>
                    {m.email && <div className="font-mono text-[11px] text-gray-400">{m.email}</div>}
                  </td>
                  <td className="px-2 py-1 text-gray-500">{m.kind}</td>
                  <td className="px-2 py-1">
                    {m.google ? (
                      <span className="font-mono text-gray-700">
                        {m.google.email}
                        {m.google.type === 'group' && <span className="ml-1 text-gray-400">(groupe)</span>}
                        {inGroup.has(m.google.email) && <span className="ml-1 font-sans text-green-700">✓ dans le groupe</span>}
                      </span>
                    ) : m.kind === 'contact' ? (
                      <span className="text-gray-500">externe, ajouté tel quel</span>
                    ) : (
                      <span className="text-orange-700">introuvable</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  )
}

// ── Contrôles du groupe dynamique : ONELA → Ouihelp → Google ────────────────
function Check({ ok, children, title }: { ok: boolean; children: ReactNode; title?: string }) {
  return (
    <div className={`flex gap-1 ${ok ? 'text-gray-600' : 'text-red-600'}`} title={title}>
      <span className="shrink-0">{ok ? '✓' : '✗'}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  )
}

function DynamicGroupChecks({ dyn }: { dyn: DistributionListDynamicGroup }) {
  const cmp = dyn.comparison
  return (
    <div className="mt-1 space-y-0.5 text-[11px]">
      {dyn.onela ? (
        <Check ok={dyn.onela.found} title={dyn.onela.error ?? undefined}>
          ONELA <span className="font-mono">{dyn.onela.name}</span>
          {dyn.onela.membersCount != null && <> · {dyn.onela.membersCount} membre(s)</>}
          {dyn.onela.error && <> · {dyn.onela.error}</>}
        </Check>
      ) : (
        <div className="text-gray-500">– ONELA : pas de groupe dynamique (liste remplie à la main)</div>
      )}
      {cmp && (
        <div
          className={`pl-3 ${cmp.onlyInGroup || cmp.onlyInList ? 'text-orange-700' : 'text-green-700'}`}
          title={`Comparé au groupe ${cmp.groupName}`}
        >
          {cmp.onlyInGroup || cmp.onlyInList
            ? `écarts avec ${cmp.comparedWith === 'onela' ? 'le groupe ONELA' : 'le groupe Ouihelp'} : ${cmp.onlyInGroup} manquant(s) dans la liste, ${cmp.onlyInList} en trop`
            : `liste identique au groupe ${cmp.comparedWith === 'onela' ? 'ONELA' : 'Ouihelp'}`}
        </div>
      )}
      <Check ok={!!dyn.ouihelp.found} title={dyn.ouihelp.error ?? undefined}>
        Ouihelp{' '}
        <span className="font-mono">{dyn.ouihelp.found?.displayName ?? dyn.ouihelp.expectedName}</span>
        {dyn.ouihelp.found ? (
          dyn.ouihelp.membersCount != null && <> · {dyn.ouihelp.membersCount} membre(s)</>
        ) : (
          <> · {dyn.ouihelp.error ? 'non lu' : 'absent'}</>
        )}
      </Check>
      <Check ok={!!dyn.google}>
        Google{' '}
        {dyn.google ? (
          <>
            <span className="font-mono">{dyn.google.email}</span>
            {dyn.google.membersCount != null && <> · {dyn.google.membersCount} membre(s)</>}
          </>
        ) : dyn.ouihelp.found ? (
          'absent (synchro Entra → Google ?)'
        ) : (
          'absent'
        )}
      </Check>
    </div>
  )
}

// ── Ligne de l'inventaire ────────────────────────────────────────────────────
type Dialog = { kind: 'create' | 'link' | 'copy'; list: DistributionListSummary }

function ListRow({
  list,
  canWrite,
  expanded,
  onToggle,
  onAction,
}: {
  list: DistributionListSummary
  canWrite: boolean
  expanded: boolean
  onToggle: () => void
  onAction: (d: Dialog) => void
}) {
  const feed = FEED_LABELS[list.feed]
  const g = GOOGLE_LABELS[list.google.status]
  const others = list.onelaAddresses.filter((a) => a !== list.primarySmtpAddress)

  return (
    <>
      <tr className="align-top hover:bg-gray-50/50">
        <td className="px-3 py-2">
          <button onClick={onToggle} className="flex items-start gap-1 text-left">
            {expanded ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />}
            <span>
              <span className="font-medium text-gray-800">{list.displayName}</span>
              <span className="block font-mono text-[11px] text-gray-500">{list.primarySmtpAddress}</span>
              {others.length > 0 && <span className="block font-mono text-[11px] text-gray-400">+ {others.join(', ')}</span>}
            </span>
          </button>
        </td>
        <td className="px-3 py-2">
          <Pill cls={feed.cls}>{feed.label}</Pill>
          {list.dynamicGroup && <DynamicGroupChecks dyn={list.dynamicGroup} />}
          <div className="mt-1 text-[11px] text-gray-500">
            {list.feed === 'dynamique'
              ? 'filtre Exchange'
              : list.directMembersCount != null && `${list.directMembersCount} membre(s) direct(s)`}
            {list.nestedGroups.length > 0 && (
              <span className="block" title={list.nestedGroups.join('\n')}>
                {list.nestedGroups.length} groupe(s) : {list.nestedGroups.slice(0, 2).join(', ')}
                {list.nestedGroups.length > 2 && '…'}
              </span>
            )}
            {list.membersError && <span className="block text-red-600" title={list.membersError}>erreur de lecture</span>}
          </div>
        </td>
        <td className="px-3 py-2">
          <Pill cls={g.cls}>{g.label}</Pill>
          {list.google.group && (
            <div className="mt-1 text-[11px]">
              <span className="font-mono text-gray-700">{list.google.group.email}</span>
              {list.google.matchedBy && list.google.status !== 'migree' && (
                <span className="block text-gray-400">candidat : {MATCHED_BY[list.google.matchedBy]}</span>
              )}
            </div>
          )}
          {list.google.conflicts.map((c) => (
            <div key={c.address} className="mt-1 flex gap-1 text-[11px] text-red-600">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span>
                {c.address} déjà prise par {c.type === 'user' ? 'l’utilisateur' : 'le groupe'} {c.usedBy}
              </span>
            </div>
          ))}
        </td>
        <td className="px-3 py-2">
          {canWrite && (
            <div className="flex flex-wrap justify-end gap-1">
              {list.google.status === 'absente' && !list.dynamicGroup && (
                <button onClick={() => onAction({ kind: 'create', list })} className={`${btnCls} border-primary-200 bg-primary-50 text-primary-700 hover:bg-primary-100`}>
                  <Plus className="h-3.5 w-3.5" /> Créer
                </button>
              )}
              {list.google.status !== 'migree' && (
                <button onClick={() => onAction({ kind: 'link', list })} className={`${btnCls} border-gray-200 text-gray-700 hover:bg-gray-50`}>
                  <Link2 className="h-3.5 w-3.5" /> Associer
                </button>
              )}
              {list.google.group && list.feed !== 'vide' && !list.dynamicGroup && (
                <button onClick={() => onAction({ kind: 'copy', list })} className={`${btnCls} border-gray-200 text-gray-700 hover:bg-gray-50`}>
                  <UserPlus className="h-3.5 w-3.5" /> Membres
                </button>
              )}
            </div>
          )}
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={4} className="p-0">
            <MembersPanel list={list} />
          </td>
        </tr>
      )}
    </>
  )
}

// ── Journal ──────────────────────────────────────────────────────────────────
const ACTION_LABELS: Record<string, string> = {
  create_group: 'Création',
  add_alias: 'Alias',
  copy_members: 'Membres',
}

function HistoryList() {
  const { data, isLoading } = useDistributionHistory()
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
        <p className="rounded-lg border border-dashed border-gray-200 py-8 text-center text-sm text-gray-400">Aucune action pour l’instant.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 text-left text-gray-500">
              <tr>
                <th className="px-3 py-2 font-medium">Date</th>
                <th className="px-3 py-2 font-medium">Liste ONELA</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Groupe Google</th>
                <th className="px-3 py-2 font-medium">Par</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.actions.map((a) => (
                <tr key={a.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-gray-500">{fmtDateTime(a.createdAt)}</td>
                  <td className="px-3 py-2">
                    <div className="text-gray-800">{a.listName ?? a.listEmail}</div>
                    {a.listName && <div className="font-mono text-[11px] text-gray-400">{a.listEmail}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className={a.status === 'success' ? 'text-green-700' : 'text-red-600'}>
                      {ACTION_LABELS[a.action] ?? a.action} {a.status === 'success' ? '✓' : '✗'}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-gray-600">
                    <span className="font-mono">{a.googleGroupEmail}</span>
                    {a.detail && <div className="mt-0.5 text-[11px] text-gray-400">{a.detail}</div>}
                    {a.errorDetails && <div className="mt-0.5 whitespace-pre-line break-all text-[11px] text-red-600">{a.errorDetails}</div>}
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

// ── Page ─────────────────────────────────────────────────────────────────────
type StatusFilter = 'toutes' | DistributionListGoogleStatus

export default function DistributionListsPage() {
  const canWrite = usePermission('migration:write')
  const { data, isLoading, error } = useDistributionLists()
  const refresh = useRefreshDistributionLists()
  const { confirm } = useConfirm()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<StatusFilter>('toutes')
  const [feed, setFeed] = useState<'toutes' | DistributionListFeed>('toutes')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)

  const lists = data?.lists ?? []
  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { toutes: lists.length, migree: 0, 'sans-alias': 0, absente: 0 }
    for (const l of lists) c[l.google.status]++
    return c
  }, [lists])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return lists.filter(
      (l) =>
        (status === 'toutes' || l.google.status === status) &&
        (feed === 'toutes' || l.feed === feed) &&
        (!q ||
          l.displayName.toLowerCase().includes(q) ||
          l.onelaAddresses.some((a) => a.includes(q)) ||
          l.primarySmtpAddress.includes(q) ||
          (l.google.group?.email.includes(q) ?? false)),
    )
  }, [lists, search, status, feed])

  const onAction = async (d: Dialog) => {
    // Un alias déjà porté par un utilisateur Google bloquera la pose : on prévient avant d'ouvrir
    if (d.kind !== 'copy' && d.list.google.conflicts.length > 0) {
      const res = await confirm({
        title: 'Adresse déjà utilisée chez Google',
        message: (
          <>
            {d.list.google.conflicts.map((c) => (
              <span key={c.address} className="block">
                <b>{c.address}</b> est déjà portée par {c.usedBy}.
              </span>
            ))}
            Cette adresse ne pourra pas être ajoutée en alias tant qu’elle n’est pas libérée. Continuer quand même ?
          </>
        ),
        confirmLabel: 'Continuer',
      })
      if (!res.confirmed) return
    }
    setDialog(d)
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50">
          <ListTree className="h-5 w-5 text-primary-600" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Migration des listes de diffusion</h1>
          <p className="text-sm text-gray-500">Listes Exchange du tenant ONELA → groupes Google</p>
        </div>
      </div>

      <div className="flex gap-2 rounded-lg border border-blue-100 bg-blue-50/50 p-3 text-xs text-blue-900">
        <Info className="h-4 w-4 shrink-0 text-blue-500" />
        <p>
          Une liste est « migrée » quand un groupe Google porte son adresse @onela.com (adresse principale ou alias). Une liste
          alimentée par un <b>groupe dynamique</b> (table de la DSI) se migre sur le groupe Google synchronisé depuis son
          équivalent Ouihelp <span className="font-mono">ONELA - SG-DYN-…</span> : on lui ajoute l’alias, la synchro gère les
          membres. Une liste sans groupe dynamique se migre en créant un groupe Google avec les mêmes membres. Les listes
          dynamiques Exchange n’ont pas d’équivalent automatique : leurs membres actuels peuvent être copiés une fois.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <input className={`${inputCls} pl-8`} placeholder="Nom ou adresse…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex overflow-hidden rounded-md border border-gray-300 text-xs">
          {(['toutes', 'absente', 'sans-alias', 'migree'] as StatusFilter[]).map((s) => (
            <button
              key={s}
              onClick={() => setStatus(s)}
              className={`px-2.5 py-2 ${status === s ? 'bg-primary-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
            >
              {s === 'toutes' ? 'Toutes' : GOOGLE_LABELS[s].label} ({counts[s]})
            </button>
          ))}
        </div>
        <select className="rounded-md border border-gray-300 px-2 py-2 text-xs" value={feed} onChange={(e) => setFeed(e.target.value as typeof feed)}>
          <option value="toutes">Toute alimentation</option>
          {(Object.keys(FEED_LABELS) as DistributionListFeed[]).map((f) => (
            <option key={f} value={f}>
              {FEED_LABELS[f].label}
            </option>
          ))}
        </select>
        <button
          onClick={() => refresh.mutate()}
          disabled={refresh.isPending}
          className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-2 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          title="Relire ONELA et Google"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refresh.isPending ? 'animate-spin' : ''}`} /> Actualiser
        </button>
      </div>
      {data && <p className="-mt-4 text-[11px] text-gray-400">Inventaire du {fmtDateTime(data.generatedAt)}</p>}

      {data?.warnings.map((w) => (
        <p key={w} className="flex gap-2 rounded-md border border-orange-200 bg-orange-50 p-2 text-xs text-orange-800">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {w}
        </p>
      ))}
      <ErrorBox error={refresh.error} />

      {isLoading ? (
        <div className="flex flex-col items-center gap-2 py-12 text-sm text-gray-400">
          <Spinner />
          Lecture des listes ONELA et de l’annuaire Google (peut prendre une minute)…
        </div>
      ) : error ? (
        <ErrorBox error={error} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 text-left text-gray-500">
              <tr>
                <th className="px-3 py-2 font-medium">Liste ONELA</th>
                <th className="px-3 py-2 font-medium">Alimentation</th>
                <th className="px-3 py-2 font-medium">Google</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-gray-400">
                    Aucune liste.
                  </td>
                </tr>
              ) : (
                visible.map((l) => (
                  <ListRow
                    key={l.id}
                    list={l}
                    canWrite={canWrite}
                    expanded={expanded === l.id}
                    onToggle={() => setExpanded(expanded === l.id ? null : l.id)}
                    onAction={onAction}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      <HistoryList />

      {dialog?.kind === 'create' && data && (
        <CreateDialog list={dialog.list} googleDomain={data.googleDomain} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'link' && <LinkDialog list={dialog.list} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'copy' && <CopyMembersDialog list={dialog.list} onClose={() => setDialog(null)} />}
    </div>
  )
}
