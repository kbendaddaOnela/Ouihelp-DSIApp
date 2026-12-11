// Parcours des groupes Entra ONELA et Ouihelp, sélection de plusieurs groupes et
// création (ou alimentation) d'un groupe Google avec leurs membres.
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2, Search, Users, X } from 'lucide-react'
import type { DistributionListGoogleGroup, EntraGroupSource, EntraGroupSummary, EntraTenant } from '@dsi-app/shared'
import { useEntraGroupMembers, useEntraGroups, useEntraGroupsMembers, useEntraToGoogle } from './hooks'
import { ActionResult, ErrorBox, GoogleGroupPicker, inputCls } from './ui'

const TENANT_LABEL: Record<EntraTenant, string> = { onela: 'ONELA', ouihelp: 'Ouihelp' }

const KIND_LABEL: Record<EntraGroupSummary['kind'], string> = {
  microsoft365: 'Microsoft 365',
  securite: 'Sécurité',
  'securite-messagerie': 'Sécurité + messagerie',
  distribution: 'Distribution',
}

export const sourceKey = (s: EntraGroupSource) => `${s.tenant}:${s.id}`

// ── Aperçu des membres d'un groupe ───────────────────────────────────────────
function GroupMembersPreview({ group }: { group: EntraGroupSummary }) {
  const { data, isLoading, error } = useEntraGroupMembers(group)
  if (isLoading) {
    return (
      <p className="flex items-center gap-1.5 px-8 py-2 text-[11px] text-gray-400">
        <Loader2 className="h-3 w-3 animate-spin" /> Lecture des membres…
      </p>
    )
  }
  if (error || data?.error) return <div className="px-8 py-2"><ErrorBox error={error ?? new Error(data!.error!)} /></div>
  const members = data?.members ?? []
  const withoutGoogle = members.filter((m) => !m.google).length
  return (
    <div className="bg-gray-50/70 px-8 py-2 text-[11px]">
      <p className="mb-1 text-gray-500">
        {members.length} utilisateur(s)
        {withoutGoogle > 0 && <span className="text-orange-700"> · {withoutGoogle} sans compte Google (ne seront pas ajoutés)</span>}
      </p>
      {group.membershipRule && (
        <p className="mb-1 text-gray-500">
          Règle : <code className="break-all text-indigo-800">{group.membershipRule}</code>
        </p>
      )}
      <ul className="max-h-48 overflow-y-auto">
        {members.map((m, i) => (
          <li key={`${m.email ?? m.displayName}-${i}`} className="flex gap-2 py-0.5">
            <span className="text-gray-800">{m.displayName}</span>
            <span className="font-mono text-gray-400">{m.email}</span>
            {m.google ? (
              <span className="font-mono text-green-700">→ {m.google.email}</span>
            ) : (
              <span className="text-orange-700">pas de compte Google</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

// ── Sélecteur de groupes ─────────────────────────────────────────────────────
export function EntraGroupPicker({
  selected,
  onChange,
}: {
  selected: EntraGroupSummary[]
  onChange: (groups: EntraGroupSummary[]) => void
}) {
  const [tenant, setTenant] = useState<EntraTenant>('ouihelp')
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 350)
    return () => clearTimeout(t)
  }, [input])

  const { data, isLoading, isFetching, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useEntraGroups(tenant, q)
  const groups = useMemo(() => data?.pages.flatMap((p) => p.groups) ?? [], [data])
  const picked = new Set(selected.map(sourceKey))

  const toggle = (g: EntraGroupSummary) =>
    onChange(picked.has(sourceKey(g)) ? selected.filter((s) => sourceKey(s) !== sourceKey(g)) : [...selected, g])

  return (
    <div className="space-y-2">
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((g) => (
            <span key={sourceKey(g)} className="inline-flex items-center gap-1 rounded-full bg-primary-50 px-2 py-0.5 text-[11px] text-primary-800">
              <span className="font-medium">{TENANT_LABEL[g.tenant]}</span> {g.displayName}
              <button onClick={() => toggle(g)} className="rounded-full p-0.5 hover:bg-primary-100" title="Retirer">
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <div className="flex overflow-hidden rounded-md border border-gray-300 text-xs">
          {(['ouihelp', 'onela'] as EntraTenant[]).map((t) => (
            <button
              key={t}
              onClick={() => {
                setTenant(t)
                setOpen(null)
              }}
              className={`px-3 py-2 ${tenant === t ? 'bg-primary-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
            >
              Entra {TENANT_LABEL[t]}
            </button>
          ))}
        </div>
        <div className="relative min-w-[200px] flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <input
            className={`${inputCls} pl-8`}
            placeholder={`Chercher un groupe ${TENANT_LABEL[tenant]} (début du nom ou d’un mot)…`}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          {isFetching && !isFetchingNextPage && <Loader2 className="absolute right-2 top-2.5 h-4 w-4 animate-spin text-gray-400" />}
        </div>
      </div>

      <ErrorBox error={error} />
      <div className="max-h-[420px] overflow-y-auto rounded-md border border-gray-200">
        {isLoading ? (
          <p className="flex items-center gap-2 px-3 py-6 text-xs text-gray-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Lecture des groupes {TENANT_LABEL[tenant]}…
          </p>
        ) : groups.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-gray-400">Aucun groupe</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {groups.map((g) => {
              const key = sourceKey(g)
              const isOpen = open === key
              return (
                <li key={key}>
                  <div className={`flex items-center gap-2 px-2 py-1.5 text-xs ${picked.has(key) ? 'bg-primary-50/60' : 'hover:bg-gray-50'}`}>
                    <input type="checkbox" checked={picked.has(key)} onChange={() => toggle(g)} />
                    <button onClick={() => setOpen(isOpen ? null : key)} className="text-gray-400 hover:text-gray-700" title="Voir les membres">
                      {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    </button>
                    <button onClick={() => toggle(g)} className="min-w-0 flex-1 text-left">
                      <span className="font-medium text-gray-800">{g.displayName}</span>
                      {g.mail && <span className="ml-2 font-mono text-gray-400">{g.mail}</span>}
                    </button>
                    {g.dynamic && <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] text-indigo-700">dynamique</span>}
                    <span className="whitespace-nowrap text-[10px] text-gray-400">{KIND_LABEL[g.kind]}</span>
                  </div>
                  {isOpen && <GroupMembersPreview group={g} />}
                </li>
              )
            })}
          </ul>
        )}
        {hasNextPage && (
          <button
            onClick={() => fetchNextPage()}
            disabled={isFetchingNextPage}
            className="flex w-full items-center justify-center gap-1.5 border-t border-gray-100 py-2 text-xs text-primary-600 hover:bg-gray-50 disabled:opacity-50"
          >
            {isFetchingNextPage && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Charger plus
          </button>
        )}
      </div>
    </div>
  )
}

/** Membres distincts des groupes choisis et ceux sans compte Google (l'API dédoublonne de la même façon). */
export function SelectionSummary({ groups }: { groups: EntraGroupSummary[] }) {
  const results = useEntraGroupsMembers(groups)
  if (groups.length === 0) return null
  const loading = results.some((r) => r.isLoading)
  const failed = results.filter((r) => r.error || r.data?.error).length
  const google = new Set<string>()
  const without = new Set<string>()
  for (const r of results) {
    for (const m of r.data?.members ?? []) {
      if (m.google) google.add(m.google.email)
      else without.add((m.email ?? m.displayName).toLowerCase())
    }
  }
  return (
    <p className="flex items-center gap-1.5 rounded-md bg-gray-50 p-2 text-xs text-gray-600">
      <Users className="h-3.5 w-3.5 shrink-0" />
      {loading ? (
        'Lecture des membres…'
      ) : (
        <span>
          {google.size} membre(s) distinct(s) à ajouter
          {without.size > 0 && <span className="text-orange-700"> · {without.size} sans compte Google, ignoré(s)</span>}
          {failed > 0 && <span className="text-red-600"> · {failed} groupe(s) illisible(s)</span>}
        </span>
      )}
    </p>
  )
}

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^onela - /, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

// ── Section de la page : groupes Entra → groupe Google ───────────────────────
export function EntraToGoogleSection({ googleDomain, canWrite }: { googleDomain: string; canWrite: boolean }) {
  const action = useEntraToGoogle()
  const [selected, setSelected] = useState<EntraGroupSummary[]>([])
  const [mode, setMode] = useState<'create' | 'existing'>('create')
  const [groupEmail, setGroupEmail] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [whoCanPost, setWhoCanPost] = useState<'organisation' | 'tout-le-monde'>('organisation')
  const [existing, setExisting] = useState<DistributionListGoogleGroup | null>(null)
  const [touched, setTouched] = useState(false)

  // Adresse et nom proposés d'après le premier groupe choisi, tant qu'ils n'ont pas été modifiés à la main
  useEffect(() => {
    if (touched) return
    const first = selected[0]
    setName(first ? first.displayName : '')
    setGroupEmail(first ? `${first.mail?.split('@')[0] ?? slug(first.displayName)}@${googleDomain}` : '')
  }, [selected, touched, googleDomain])

  const reset = () => {
    action.reset()
    setSelected([])
    setExisting(null)
    setTouched(false)
    setDescription('')
  }

  const target = mode === 'create' ? groupEmail.trim() : (existing?.email ?? '')
  const ready = selected.length > 0 && !!target && (mode === 'existing' || !!name.trim())

  return (
    <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
      <div>
        <h2 className="text-sm font-semibold text-gray-900">Groupes ONELA / Ouihelp → groupe Google</h2>
        <p className="text-xs text-gray-500">
          Choisissez un ou plusieurs groupes Entra, puis créez un groupe Google avec leurs membres ou ajoutez-les à un groupe
          existant. Les membres sont copiés une fois : le groupe Google ne suit pas les changements des groupes Entra.
        </p>
      </div>

      {action.data ? (
        <>
          <ActionResult result={action.data} />
          <button onClick={reset} className="rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700">
            Nouvelle sélection
          </button>
        </>
      ) : (
        <>
          <EntraGroupPicker selected={selected} onChange={setSelected} />
          <SelectionSummary groups={selected} />

          {canWrite && selected.length > 0 && (
            <div className="space-y-2 rounded-md border border-gray-200 p-3">
              <div className="flex gap-4 text-xs text-gray-700">
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={mode === 'create'} onChange={() => setMode('create')} /> Créer un groupe Google
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={mode === 'existing'} onChange={() => setMode('existing')} /> Ajouter à un groupe existant
                </label>
              </div>

              {mode === 'create' ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-700">Adresse du groupe Google</label>
                    <input
                      className={`${inputCls} font-mono`}
                      value={groupEmail}
                      onChange={(e) => {
                        setTouched(true)
                        setGroupEmail(e.target.value)
                      }}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-700">Nom</label>
                    <input
                      className={inputCls}
                      value={name}
                      onChange={(e) => {
                        setTouched(true)
                        setName(e.target.value)
                      }}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-700">Description (facultatif)</label>
                    <input
                      className={inputCls}
                      placeholder="Membres repris des groupes choisis"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-700">Qui peut écrire</label>
                    <select className={inputCls} value={whoCanPost} onChange={(e) => setWhoCanPost(e.target.value as typeof whoCanPost)}>
                      <option value="organisation">Adresses de l’organisation</option>
                      <option value="tout-le-monde">Tout le monde, y compris l’extérieur</option>
                    </select>
                  </div>
                </div>
              ) : existing ? (
                <div className="flex items-start justify-between gap-2 rounded-md border border-gray-200 p-2 text-xs">
                  <div>
                    <div className="font-medium text-gray-800">{existing.name}</div>
                    <div className="font-mono text-gray-500">{existing.email}</div>
                  </div>
                  <button onClick={() => setExisting(null)} className="text-primary-600 hover:underline">
                    Changer
                  </button>
                </div>
              ) : (
                <GoogleGroupPicker onSelect={setExisting} />
              )}

              <ErrorBox error={action.error} />
              <div className="flex justify-end">
                <button
                  disabled={!ready || action.isPending}
                  onClick={() =>
                    action.mutate({
                      sourceGroups: selected.map((g) => ({ tenant: g.tenant, id: g.id })),
                      createGroup: mode === 'create',
                      groupEmail: target,
                      name: name.trim(),
                      description,
                      whoCanPost,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700 disabled:opacity-50"
                >
                  {action.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                  {mode === 'create' ? 'Créer le groupe et ajouter les membres' : 'Ajouter les membres'}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
