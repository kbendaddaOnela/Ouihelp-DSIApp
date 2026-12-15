import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowRight, ExternalLink, Loader2, Search, Users, X } from 'lucide-react'
import type { XimiPreparation, XimiSourceSite, XimiTargetSite } from '@dsi-app/shared'
import {
  useCreateXimiMigration,
  useXimiPreparation,
  useXimiTargetGroups,
  useXimiTargetSites,
} from '../hooks/useXimiMigration'

const GROUPS_ORIGIN: Record<XimiPreparation['groupsOrigin'], string> = {
  plan: "d'après l'export des droits DSI",
  agency: "d'après la table des agences",
  source: 'lus sur le site ONELA',
  none: 'aucun groupe trouvé, à ajouter à la main',
}

function useDebounced(value: string, ms = 350): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return debounced
}

/** Relecture avant lancement : site Ouihelp cible et groupes de sécurité. */
export function XimiPreparationPanel({
  site,
  onClose,
  onCreated,
}: {
  site: XimiSourceSite
  onClose: () => void
  onCreated: () => void
}) {
  const name = site.displayName ?? site.name
  const prep = useXimiPreparation({ id: site.id, name, webUrl: site.webUrl ?? '' })
  const create = useCreateXimiMigration()

  // null = l'opérateur n'a rien changé, on suit la proposition.
  const [target, setTarget] = useState<XimiTargetSite | 'create' | null>(null)
  const [editedGroups, setEditedGroups] = useState<XimiPreparation['groups'] | null>(null)

  const match = prep.data?.match ?? null
  const chosen = target ?? (match && !match.site.alreadyUsed ? match.site : null)
  const groups = editedGroups ?? prep.data?.groups ?? []

  const launch = () => {
    if (!chosen) return
    create.mutate(
      {
        sourceSiteId: site.id,
        sourceSiteUrl: site.webUrl ?? '',
        sourceSiteName: name,
        existingTargetSiteUrl: chosen === 'create' ? undefined : chosen.webUrl,
        dynamicGroupNames: groups.map((g) => g.name),
      },
      { onSuccess: onCreated },
    )
  }

  return (
    <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50/40 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-gray-900">{name}</h3>
          <p className="truncate text-xs text-gray-500">{site.webUrl}</p>
        </div>
        <button onClick={onClose} aria-label="Fermer" className="text-gray-400 hover:text-gray-600">
          <X className="h-4 w-4" />
        </button>
      </div>

      {prep.isPending ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Recherche du site identique sur Ouihelp et lecture des droits…
        </p>
      ) : prep.isError ? (
        <div className="mt-3 text-sm text-red-700">
          {prep.error.message}{' '}
          <button onClick={() => void prep.refetch()} className="font-medium underline">
            Réessayer
          </button>
        </div>
      ) : (
        <>
          <section className="mt-4">
            <h4 className="text-xs font-semibold text-gray-700">Site Ouihelp de destination</h4>
            {chosen === null ? (
              <p className="mt-1 text-xs text-amber-700">
                {match
                  ? `Le site identique (${match.site.webUrl}) est déjà la cible d'une autre migration. Cherche un autre site.`
                  : "Aucun site identique trouvé. Cherche-le ci-dessous, ou choisis d'en créer un."}
              </p>
            ) : chosen === 'create' ? (
              <p className="mt-1 text-sm text-gray-800">
                Nouveau site : <span className="text-gray-500">{prep.data.newSiteUrl}</span>
              </p>
            ) : (
              <>
                <a
                  href={chosen.webUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex max-w-full items-center gap-1.5 text-sm text-gray-800 hover:text-blue-600"
                >
                  <ArrowRight className="h-4 w-4 shrink-0 text-blue-600" />
                  <span className="shrink-0 font-medium">{chosen.name}</span>
                  <span className="truncate text-xs text-gray-500">{chosen.webUrl}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
                {chosen.id === match?.site.id && (
                  <p className="text-xs text-gray-500">
                    {match.reason === 'url'
                      ? 'Trouvé automatiquement : même URL.'
                      : 'Trouvé automatiquement : même nom, mais URL différente. Vérifie que c’est le bon.'}
                  </p>
                )}
                <p className="mt-1 text-xs text-gray-500">
                  Le contenu et les droits déjà présents sur ce site sont conservés. Si un fichier
                  existe des deux côtés, la version la plus récente est gardée.
                </p>
              </>
            )}
            <TargetSiteSearch onPick={setTarget} />
            {!match && chosen !== 'create' && (
              <button
                onClick={() => setTarget('create')}
                className="mt-2 text-xs font-medium text-blue-700 hover:underline"
              >
                Créer un nouveau site ({prep.data.newSiteUrl})
              </button>
            )}
          </section>

          <section className="mt-4">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-gray-700">
              <Users className="h-3.5 w-3.5" />
              Groupes de sécurité du site
              <span className="font-normal text-gray-500">
                ({GROUPS_ORIGIN[prep.data.groupsOrigin]})
              </span>
            </h4>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {groups.map((g) => (
                <span
                  key={g.name}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium ${
                    g.exists ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {g.name}
                  {!g.exists && ' (introuvable sur Ouihelp)'}
                  <button
                    onClick={() => setEditedGroups(groups.filter((x) => x.name !== g.name))}
                    aria-label={`Retirer ${g.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {groups.length === 0 && (
                <span className="text-xs text-amber-700">
                  Aucun groupe : personne ne recevra d'accès au site.
                </span>
              )}
            </div>
            <GroupSearch
              onPick={(groupName) =>
                !groups.some((g) => g.name === groupName) &&
                setEditedGroups([...groups, { name: groupName, exists: true }])
              }
            />
            {prep.data.folders.map((f) => (
              <p key={f.type} className="mt-2 text-xs text-gray-600">
                <span className="font-medium">
                  Dossier {f.type === 'clients' ? 'Clients' : 'Intervenants'} :
                </span>{' '}
                {f.principals.join(', ')}
              </p>
            ))}
          </section>

          {prep.data.warnings.length > 0 && (
            <ul className="mt-4 space-y-1 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              {prep.data.warnings.map((w) => (
                <li key={w} className="flex gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  {w}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 flex items-center justify-end gap-3">
            {create.isError && (
              <p className="flex-1 text-xs text-red-700">{create.error.message}</p>
            )}
            <button
              onClick={launch}
              disabled={!chosen || create.isPending}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              {create.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Lancer le transfert
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function TargetSiteSearch({ onPick }: { onPick: (site: XimiTargetSite) => void }) {
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim())
  const enabled = q.length >= 2
  const { data, isFetching, error } = useXimiTargetSites(q, enabled)
  return (
    <SearchBox
      value={query}
      onChange={setQuery}
      placeholder="Chercher un autre site Ouihelp par nom, ou coller son URL…"
      loading={isFetching}
      error={error}
      open={enabled && !!data}
      empty="Aucun site trouvé sur Ouihelp."
      items={(data?.sites ?? []).map((s) => ({
        key: s.id,
        label: s.name,
        detail: s.alreadyUsed ? "déjà cible d'une autre migration" : s.webUrl,
        disabled: s.alreadyUsed,
        onPick: () => onPick(s),
      }))}
    />
  )
}

function GroupSearch({ onPick }: { onPick: (name: string) => void }) {
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim())
  const enabled = q.length >= 2
  const { data, isFetching, error } = useXimiTargetGroups(q, enabled)
  return (
    <SearchBox
      value={query}
      onChange={setQuery}
      placeholder="Ajouter un groupe Ouihelp (début du nom)…"
      loading={isFetching}
      error={error}
      open={enabled && !!data}
      empty="Aucun groupe trouvé."
      items={(data?.groups ?? []).map((g) => ({
        key: g.id,
        label: g.displayName,
        detail: g.mail ?? '',
        onPick: () => onPick(g.displayName),
      }))}
    />
  )
}

function SearchBox({
  value,
  onChange,
  placeholder,
  loading,
  error,
  open,
  empty,
  items,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  loading: boolean
  error: Error | null
  open: boolean
  empty: string
  items: Array<{
    key: string
    label: string
    detail: string
    disabled?: boolean
    onPick: () => void
  }>
}) {
  return (
    <div className="mt-2 max-w-xl">
      <div className="relative">
        {loading ? (
          <Loader2 className="absolute left-2.5 top-2 h-3.5 w-3.5 animate-spin text-gray-400" />
        ) : (
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-400" />
        )}
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="w-full rounded border border-gray-300 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-blue-500 focus:outline-none"
        />
      </div>
      {error && <p className="mt-1 text-xs text-red-700">{error.message}</p>}
      {open && (
        <ul className="mt-1 max-h-48 divide-y divide-gray-100 overflow-y-auto rounded border border-gray-200 bg-white text-xs">
          {items.length === 0 && <li className="px-3 py-2 text-gray-500">{empty}</li>}
          {items.map((i) => (
            <li key={i.key}>
              <button
                disabled={i.disabled}
                onClick={() => {
                  i.onPick()
                  onChange('')
                }}
                className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-blue-50 disabled:opacity-50 disabled:hover:bg-transparent"
              >
                <span className="shrink-0 font-medium text-gray-800">{i.label}</span>
                <span className="truncate text-gray-500">{i.detail}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
