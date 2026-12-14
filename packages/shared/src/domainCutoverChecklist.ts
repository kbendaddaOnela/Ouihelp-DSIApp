// Check-list de la bascule onela.com : toutes les étapes du runbook (docs/plan-bascule-onela-com.md)
// et de la présentation, dans l'ordre. La définition vit ici (partagée API / web) ; l'état coché
// est en base (table domain_cutover_checklist), par identifiant d'étape.
import type { DomainCoverage, DomainCutoverInventory } from './types/domainCutover'

/** Indicateur calculé à partir du dernier inventaire ou contrôle de couverture affiché. */
export type ChecklistAutoCheck =
  | 'sync-off'
  | 'no-subdomain'
  | 'references-read'
  | 'inventory-clean'
  | 'coverage-zero'
  | 'no-blockers'
  | 'domain-removed'

export type ChecklistWhere =
  | 'DSI App'
  | 'Entra ONELA'
  | 'Entra Connect'
  | 'Entra Ouihelp'
  | 'Intune Ouihelp'
  | 'Exchange ONELA'
  | 'Console Google'
  | 'Gmail'
  | 'DNS'
  | 'Azure App Service'
  | 'Communication'
  | 'DSI'

export interface ChecklistItem {
  id: string
  title: string
  /** Où ça se fait */
  where: ChecklistWhere[]
  /** Moment précis dans la phase (heure, jour) */
  when?: string
  detail?: string
  auto?: ChecklistAutoCheck
  /** Étape critique pour le go / no-go ou point de non-retour */
  critical?: boolean
}

export interface ChecklistPhase {
  id: string
  title: string
  dates: string
  note?: string
  items: ChecklistItem[]
}

export const DOMAIN_CUTOVER_CHECKLIST: ChecklistPhase[] = [
  {
    id: 'prep',
    title: '1. Préparer',
    dates: 'du 02 au 11/12',
    note: 'Rien de visible pour les utilisateurs.',
    items: [
      {
        id: 'prep-auth-mode',
        title: 'Vérifier le mode d’authentification avant de couper la synchro',
        where: ['Entra Connect'],
        detail:
          'Synchronisation du hachage de mot de passe : sans impact sur les sessions Windows. Authentification directe (PTA) ou ADFS : les comptes convertis perdent leur mot de passe cloud, à réinitialiser.',
      },
      {
        id: 'prep-sync',
        title: 'Désactiver la synchro Entra Connect',
        where: ['Entra Connect', 'Entra ONELA'],
        when: 'ven. 11/12',
        detail:
          'Conversion des objets en comptes cloud : jusqu’à 72 h. Aucun impact sur les PC hybrides (session par l’AD). Ensuite, un mot de passe changé dans l’AD ne remonte plus dans Entra ONELA.',
        auto: 'sync-off',
        critical: true,
      },
      {
        id: 'prep-permissions',
        title: 'Droits de l’application ONELA',
        where: ['Entra ONELA'],
        detail:
          'Graph (type Application, consentement administrateur accordé) : User.ReadWrite.All, Domain.ReadWrite.All, Application.Read.All, Group.Read.All, OrgContact.Read.All. Rôle Entra « Administrateur de rôle privilégié » (UPN des comptes admins). Rôle Exchange qui permet de modifier boîtes, groupes et contacts.',
        auto: 'references-read',
      },
      {
        id: 'prep-coverage',
        title: 'Contrôle de couverture : 0 objet manquant, chaque objet a son compte Google',
        where: ['DSI App'],
        detail:
          'Module Bascule onela.com → Lancer le contrôle. Chaque objet ONELA doit exister dans Entra Ouihelp (@mig.onela.com) ou chez Google, et avoir un compte Google actif (une de ses adresses en @onela.com ou @mig.onela.com). Les anciennes adresses pnom@onela.com ne sont pas exigées : une règle de routage Google s’en charge.',
        auto: 'coverage-zero',
        critical: true,
      },
      {
        id: 'prep-missing',
        title: 'Traiter chaque objet manquant',
        where: ['Entra Ouihelp', 'Console Google'],
        detail: 'Compte Ouihelp, alias Google, groupe Google (listes de distribution), ou décision « abandonnée » notée.',
      },
      {
        id: 'prep-pnom-aliases',
        title: 'Anciennes adresses pnom@onela.com reçues chez Google',
        where: ['Console Google'],
        detail:
          'Le SCIM pousse prenom.nom@onela.com, sans les anciennes adresses. Une règle de routage Google redirige pnom@onela.com : tester une ancienne adresse depuis une boîte externe.',
      },
      {
        id: 'prep-subdomain',
        title: 'Retirer le sous-domaine test-mig.onela.com du tenant ONELA',
        where: ['Entra ONELA'],
        detail: 'Entra ONELA → Domaines personnalisés. Il bloque le retrait d’onela.com.',
        auto: 'no-subdomain',
      },
      {
        id: 'prep-simulation',
        title: 'Inventaire, puis simulation relue',
        where: ['DSI App'],
        detail: 'Filtres « Erreur » et « À la main », export CSV.',
      },
      {
        id: 'prep-dkim',
        title: 'DKIM Google pour onela.com',
        where: ['Console Google', 'DNS'],
        detail: 'Générer la clé, publier l’enregistrement google._domainkey, démarrer l’authentification.',
        critical: true,
      },
      {
        id: 'prep-catchall',
        title: 'Boîte « destinataires inconnus »',
        where: ['Console Google'],
        detail: 'Gmail → Routage : les adresses inconnues vont vers une boîte DSI pendant 30 jours au lieu d’être rejetées.',
      },
      {
        id: 'prep-smtp-relay',
        title: 'Applications et copieurs qui envoient par Office 365 → relais SMTP Google',
        where: ['DSI'],
        detail: 'Tout ce qui utilise smtp.office365.com. Identifier les plages 194.50.29.0/24 et 185.29.180.0/24 du SPF.',
      },
      {
        id: 'prep-dns-access',
        title: 'Accès au DNS d’onela.com testé, valeurs actuelles notées',
        where: ['DNS'],
        detail: 'MX, SPF, DMARC, DKIM selector1/2, autodiscover, MS=, enterpriseregistration/enrollment.',
        critical: true,
      },
      {
        id: 'prep-comm-users',
        title: 'Message aux utilisateurs',
        where: ['Communication'],
        when: 'lun. 07/12, rappel jeu. 10/12',
        detail:
          'Plus d’Outlook ni de Teams ONELA à partir du 10/12 au soir. Rien ne change pour Gmail, agendas, Drive, adresses et connexion Google. PC Entra Joined pas encore basculé : nouvel identifiant à la connexion.',
      },
      {
        id: 'prep-comm-senders',
        title: 'Prévenir les expéditeurs en masse (Xelya, Brevo, Ximi)',
        where: ['Communication'],
        when: 'lun. 07/12',
        detail: 'Rien à faire de leur côté, sauf filtrage par adresse IP.',
      },
      {
        id: 'prep-ttl',
        title: 'TTL du MX à 300 s',
        where: ['DNS'],
        when: 'mar. 08/12',
        detail: 'Pour que la bascule et un éventuel retour arrière se propagent en quelques minutes.',
        critical: true,
      },
      {
        id: 'prep-pc',
        title: 'PC Entra Joined ONELA : basculer en priorité',
        where: ['DSI App'],
        detail:
          'Avant le 14/12 si possible : après le renommage, l’utilisateur tape son nouvel identifiant @onelaservices.onmicrosoft.com (profil conservé, PIN Windows Hello non garanti). La DSI App retrouve quand même le compte Ouihelp.',
      },
      {
        id: 'prep-agent-script',
        title: 'Script de plateforme de l’agent publié dans Intune Ouihelp',
        where: ['Intune Ouihelp'],
        detail: 'Seul moyen de le mettre à jour sur les PC déjà basculés.',
      },
      {
        id: 'prep-bitlocker',
        title: 'Export de précaution des clés BitLocker',
        where: ['Entra ONELA'],
        detail: 'Les clés restent lisibles dans Entra ONELA (tenant conservé). Exporter aussi celles présentes seulement dans l’AD.',
      },
      {
        id: 'prep-go',
        title: 'Go / no-go',
        where: ['DSI'],
        when: 'avant la bascule MX',
        detail:
          'Couverture à 0 manquant, DKIM actif, TTL à 300 s depuis plus de 24 h, synchro coupée (ou conversion en cours), accès DNS testé. Un critère manquant : on décale la bascule MX, pas l’échéance du 15/12.',
        critical: true,
      },
    ],
  },
  {
    id: 'mx',
    title: '2. Basculer le MX vers Google',
    dates: 'samedi 12/12, 13 h 20',
    note: 'Fait le samedi 12/12 à 13 h 20. Réversible jusqu’au renommage du mardi 15/12, 11 h 30. Les redirections Exchange sont encore en place, aucun mail perdu.',
    items: [
      {
        id: 'mx-switch',
        title: 'MX onela.com → smtp.google.com (priorité 1)',
        where: ['DNS'],
        when: 'sam. 12/12, 13 h 20',
        detail: 'Supprimer onela-com.mail.protection.outlook.com. Contrôle : dig MX onela.com sur deux résolveurs publics.',
        critical: true,
      },
      {
        id: 'mx-tests',
        title: 'Tests de réception depuis une boîte externe',
        where: ['Gmail'],
        when: 'sam. 12/12',
        detail:
          'Ancienne adresse (pnom@), nouveau format (prenom.nom@), une BAL partagée, une liste, un nouvel arrivant, une adresse inconnue (doit arriver dans la boîte DSI).',
      },
      {
        id: 'mx-routing-off',
        title: 'ONELA_ROUTING_ENABLED=false',
        where: ['Azure App Service'],
        when: 'lun. 14/12',
        detail: 'Redémarre le conteneur. Créer un compte de test : l’étape 3 « Routage ONELA » doit être « sautée ».',
      },
      {
        id: 'mx-trace',
        title: 'Trace des messages Exchange ONELA',
        where: ['Exchange ONELA'],
        when: 'lun. 14/12',
        detail:
          'L’entrant externe tombe à zéro. Ce qui arrive encore vient des copieurs (scan-…@onela.com), des notifications Teams ONELA ou d’une règle Google.',
      },
      {
        id: 'mx-dual-off',
        title: 'Règle Google « Dual delivery → Exchange ONELA » désactivée',
        where: ['Console Google'],
        when: 'lun. 14/12',
        detail:
          'Gmail → Paramètres → Routage. Elle copiait chaque mail reçu vers Exchange ONELA. Après le retrait du domaine, supprimer aussi l’hôte « Exchange ONELA ».',
      },
      {
        id: 'mx-catchall-watch',
        title: 'Relever la boîte « destinataires inconnus » deux fois par jour',
        where: ['Console Google'],
        when: 'du 12 au 15/12',
        detail: 'Chaque adresse trouvée devient un alias ou un groupe.',
      },
    ],
  },
  {
    id: 'domain',
    title: '3. Déplacer le domaine vers Ouihelp',
    dates: 'mardi 15/12, 11 h 30',
    note: 'Lundi 14/12 : vérifications (inventaire, contrôle, simulation). Mardi 15/12 à 11 h 30 : renommage puis retrait, point de non-retour.',
    items: [
      {
        id: 'domain-inventory',
        title: 'Inventaire : synchro coupée, plus de sous-domaine, références lisibles',
        where: ['DSI App'],
        when: 'lun. 14/12',
        auto: 'inventory-clean',
      },
      {
        id: 'domain-simulation',
        title: 'Nouvelle simulation relue',
        where: ['DSI App'],
        when: 'lun. 14/12',
        detail: 'Filtres « Erreur » et « À la main ».',
      },
      {
        id: 'domain-execute',
        title: 'Exécution du renommage',
        where: ['DSI App'],
        when: 'mar. 15/12, 11 h 30',
        detail:
          'Admin, taper onela.com pour confirmer. UPN, 2 min de réplication, Exchange (nouvelle adresse principale, adresses @onela.com retirées, MailUsers de routage supprimés), purge de la corbeille Entra.',
        critical: true,
      },
      {
        id: 'domain-manual',
        title: 'Traiter les lignes « À la main », relancer pour les erreurs',
        where: ['DSI App', 'Entra ONELA'],
        detail: 'Applications (URI d’identifiant), contacts, conflits. Relancer ne refait que ce qui reste.',
      },
      {
        id: 'domain-verify',
        title: 'Vérification : plus rien ne bloque',
        where: ['DSI App'],
        when: '30 min après',
        detail: 'Relancer l’inventaire.',
        auto: 'no-blockers',
      },
      {
        id: 'domain-remove',
        title: 'Retirer onela.com du tenant ONELA',
        where: ['DSI App'],
        when: 'mar. 15/12, après vérification',
        detail: 'Admin, confirmation tapée. Le serveur refait la vérification avant d’appeler Microsoft.',
        auto: 'domain-removed',
        critical: true,
      },
      {
        id: 'domain-add-ouihelp',
        title: 'Ajouter onela.com dans Entra Ouihelp',
        where: ['Entra Ouihelp', 'DNS'],
        when: 'mar. 15/12',
        detail: 'Domaines personnalisés → publier le TXT MS=… → vérifier. mig.onela.com devient son sous-domaine.',
        critical: true,
      },
      {
        id: 'domain-dns-cleanup',
        title: 'Nettoyer le DNS',
        where: ['DNS'],
        when: 'mar. 15/12',
        detail:
          'Supprimer l’ancien MS= d’ONELA, autodiscover, selector1/2._domainkey ; retirer include:spf.protection.outlook.com du SPF. Garder enterpriseregistration et enterpriseenrollment.',
      },
      {
        id: 'domain-tests',
        title: 'Tests de réception et d’envoi',
        where: ['Gmail'],
        when: 'mar. 15/12',
        detail: 'Comme le 12/12, plus un envoi Gmail → boîte externe : SPF, DKIM et DMARC à « pass » dans les en-têtes.',
      },
    ],
  },
  {
    id: 'after',
    title: '4. Après le 15/12',
    dates: 'décembre → janvier',
    items: [
      {
        id: 'after-pc',
        title: 'Continuer la bascule des PC restants',
        where: ['DSI App'],
        detail: 'Le tenant ONELA est conservé et l’AD n’a pas d’obligation d’arrêt au 31/12.',
      },
      {
        id: 'after-licenses',
        title: 'Licences ONELA ramenées à 1',
        where: ['Entra ONELA'],
        when: '31/12',
        detail:
          'Les BAL sans licence sont supprimées au bout de 30 jours. Une boîte à garder pour raison légale est mise en conservation AVANT le retrait de sa licence.',
      },
      {
        id: 'after-catchall-off',
        title: 'Couper la boîte « destinataires inconnus »',
        where: ['Console Google'],
        when: 'mi-janvier',
      },
      {
        id: 'after-dmarc',
        title: 'DMARC durci',
        where: ['DNS'],
        when: 'fin janvier',
        detail:
          'p=quarantine après 4 à 6 semaines de rapports propres (dsi@onela.com doit exister chez Google pour les recevoir), puis p=reject.',
      },
      {
        id: 'after-primary',
        title: 'Comptes Ouihelp passés de @mig.onela.com en @onela.com (Google suit par SCIM)',
        where: ['Entra Ouihelp'],
        when: 'plus tard',
        detail: 'Change l’identifiant de connexion des utilisateurs : projet à part, avec un pilote.',
      },
    ],
  },
]

export const DOMAIN_CUTOVER_CHECKLIST_IDS: ReadonlySet<string> = new Set(
  DOMAIN_CUTOVER_CHECKLIST.flatMap((p) => p.items.map((i) => i.id))
)

/** Libellé de la coche automatique (colonne « Fait par »). */
export const CHECKLIST_AUTO_BY = 'Vérification automatique'

/**
 * Indicateurs qui suffisent à prouver l'étape : celle-ci se coche seule quand l'inventaire ou le
 * contrôle le confirme. « references-read » n'en fait pas partie : lire les références ne prouve
 * pas que tous les droits sont en place, il reste une simple indication.
 */
export const CHECKLIST_AUTO_TICKS: ReadonlySet<ChecklistAutoCheck> = new Set<ChecklistAutoCheck>([
  'sync-off',
  'no-subdomain',
  'inventory-clean',
  'coverage-zero',
  'no-blockers',
  'domain-removed',
])

/**
 * État d'un indicateur d'après un inventaire ou un contrôle de couverture : ok = vérifié,
 * null = la source nécessaire n'a pas été fournie (rien à en conclure).
 */
export function evaluateChecklistAuto(
  check: ChecklistAutoCheck,
  inv: DomainCutoverInventory | undefined,
  cov: DomainCoverage | undefined
): { ok: boolean; label: string } | null {
  if (check === 'coverage-zero') {
    if (!cov) return null
    const t = cov.totals
    const left = t.manquante + t.erreur
    const gmail = (t.mxRefused ?? 0) + (t.mxToConfirm ?? 0)
    if (left > 0) return { ok: false, label: `Contrôle : ${left} manquant(s) ou en erreur` }
    if ((t.mxRefused ?? 0) > 0) return { ok: false, label: `Contrôle : ${t.mxRefused} objet(s) sans compte Google` }
    if (gmail > 0) return { ok: false, label: `Contrôle : ${t.mxToConfirm} objet(s) à confirmer chez Google` }
    // Un avertissement (annuaire Ouihelp ou Google mal lu) empêche de conclure
    if (cov.warnings.length > 0) return { ok: false, label: 'Contrôle : 0 manquant, mais avec des avertissements' }
    return { ok: true, label: 'Contrôle : 0 manquant, chaque objet a son compte Google' }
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
    case 'inventory-clean': {
      const missing = [
        inv.sync.enabled && 'synchro active',
        inv.subdomains.length > 0 && inv.subdomains.join(', '),
        !inv.referencesRead && 'références non lues',
      ].filter(Boolean)
      return { ok: missing.length === 0, label: missing.length === 0 ? 'Inventaire : prêt' : `Inventaire : ${missing.join(' · ')}` }
    }
    case 'no-blockers': {
      const clean = !inv.domainPresent || (inv.blockers.length === 0 && inv.warnings.length === 0)
      const label = clean
        ? 'Inventaire : plus rien ne bloque'
        : inv.blockers.length > 0
          ? `Inventaire : ${inv.blockers.length} blocage(s)`
          : `Inventaire : ${inv.warnings.length} avertissement(s)`
      return { ok: clean, label }
    }
    case 'domain-removed':
      return { ok: !inv.domainPresent, label: inv.domainPresent ? `Inventaire : ${inv.domain} encore déclaré` : `Inventaire : ${inv.domain} retiré` }
  }
}

/**
 * Coches automatiques à appliquer après un inventaire ou un contrôle : coche ce qui est prouvé, et
 * ne décoche que ce qui avait été coché automatiquement (une coche à la main n'est jamais retirée).
 */
export function planChecklistAutoUpdates(
  states: ReadonlyArray<{ itemId: string; done: boolean; doneBy: string | null }>,
  inv: DomainCutoverInventory | undefined,
  cov: DomainCoverage | undefined,
  only: ReadonlySet<ChecklistAutoCheck> = CHECKLIST_AUTO_TICKS
): Array<{ itemId: string; done: boolean }> {
  const byId = new Map(states.map((s) => [s.itemId, s]))
  const updates: Array<{ itemId: string; done: boolean }> = []
  for (const item of DOMAIN_CUTOVER_CHECKLIST.flatMap((p) => p.items)) {
    if (!item.auto || !CHECKLIST_AUTO_TICKS.has(item.auto) || !only.has(item.auto)) continue
    const result = evaluateChecklistAuto(item.auto, inv, cov)
    if (!result) continue
    const cur = byId.get(item.id)
    if (result.ok && !cur?.done) updates.push({ itemId: item.id, done: true })
    else if (!result.ok && cur?.done && cur.doneBy === CHECKLIST_AUTO_BY) updates.push({ itemId: item.id, done: false })
  }
  return updates
}

/**
 * Vérifications légères, faites à chaque ouverture de la check-list (deux lectures Graph) : sans
 * elles, une étape faite dans la console (synchro coupée, sous-domaine retiré) ne se cochait
 * qu'au prochain inventaire complet lancé à la main.
 */
export const CHECKLIST_QUICK_CHECKS: ReadonlySet<ChecklistAutoCheck> = new Set<ChecklistAutoCheck>([
  'sync-off',
  'no-subdomain',
  'domain-removed',
])

export type ChecklistQuickState = Pick<DomainCutoverInventory, 'sync' | 'subdomains' | 'domainPresent'>

/** Coches automatiques déduites de l'état léger : seules les étapes de CHECKLIST_QUICK_CHECKS. */
export function planChecklistQuickUpdates(
  states: ReadonlyArray<{ itemId: string; done: boolean; doneBy: string | null }>,
  quick: ChecklistQuickState
): Array<{ itemId: string; done: boolean }> {
  // Ces trois vérifications ne lisent que sync, subdomains et domainPresent
  return planChecklistAutoUpdates(states, quick as DomainCutoverInventory, undefined, CHECKLIST_QUICK_CHECKS)
}
