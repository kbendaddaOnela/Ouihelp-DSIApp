# DSI App ONELA — Module Migration M365 → Google Workspace

> Documentation de référence du module de migration.
> Dernière mise à jour : **26/06/2026**.

---

## 1. Contexte & objectif

Application interne ONELA pilotant la migration **Microsoft 365 (tenant ONELA)** → **Google Workspace (tenant GOH)** des utilisateurs et boîtes mail partagées.

- **Stack** : monorepo pnpm — `apps/api` (Hono + Drizzle/MySQL), `apps/web` (React + TanStack Query + Tailwind).
- **Auth** : Entra ID (MSAL).
- **Hébergement** : Azure App Service (API conteneurisée) + Azure Static Web Apps (front).
- **Période de migration** : mai → novembre 2026, par lots, pilotée par la DSI.
- **Particularité** : le tenant source M365 reste actif pendant la transition (dual-delivery via redirection Exchange) → orchestration utilisateur par utilisateur, avec reprise, pause et suivi d'erreurs.

---

## 2. Modules de l'application

| Module | Rôle |
|---|---|
| **migration** | Migration d'un utilisateur : mail + calendrier + contacts + alias + send-as + OU + redirection Exchange. Le plus gros et le plus critique. |
| **shared-mailbox** | Boîtes partagées Exchange → **compte Google classique** (licence Business Plus + délégations Gmail). Worker indépendant. Ancien mode Google Group conservé en lecture. Voir §14. |
| **migration-targets** | Import CSV de la cible totale (dashboard de suivi global par département/site). |
| **inventory** | Cache Entra (users + devices), sync incrémentale. |
| **budget** | Suivi des coûts (entité de facturation, quantité, coût unitaire). |
| **onela-contacts** | Annuaire ONELA partagé poussé dans les Google Contacts de chaque user (People API). |
| **sharepoint-migration** | Bibliothèques de sites SharePoint ONELA → Google Shared Drives (Drives partagés). Worker indépendant, transfert arborescent avec dates + « modifié par » préservés. Voir §12. |
| **accounts** | Création de comptes (onboarding nouvel arrivant) : GOH → MailContact routage ONELA léger → finalize Google auto (OU `/onela.com` + alias). Voir §13. |

---

## 3. Étapes de migration d'un utilisateur (séquence opérationnelle 1→8)

La carte de migration présente les étapes dans l'ordre d'exécution :

1. **Migration mail** — import MIME Exchange → Gmail (le plus long).
2. **Alias Google** — ajout de l'alias `prenom.nom@onela.com`.
3. **Nouveau format** — alias + send-as + définition par défaut.
4. **OU onela.com** — déplacement dans l'OU Google de destination.
5. **Redirection Exchange** — dual-delivery (ForwardingSmtpAddress).
6. **Migration calendrier** — events Exchange → Google Calendar.
7. **Migration contacts** — contacts personnels Exchange → Google Contacts.
8. **Intégration contacts ONELA** — annuaire partagé poussé dans les Google Contacts (libellé unique « ONELA »).

---

## 4. Stratégie opérationnelle (version stabilisée — juin 2026)

Apprise après un raté sur Marketing/Formation : si la migration tourne sur la fenêtre vendredi→lundi pendant que l'utilisateur continue à traiter ses mails dans Outlook, l'état figé côté Gmail diverge (mails non lus/non classés côté Gmail alors que traités côté Outlook).

**Procédure à partir du lot RH :**

1. **Vendredi 18h** — lancer la migration de **2 utilisateurs max** (limite worker `MAX_CONCURRENT_MAIL=2`).
2. **Activer immédiatement** : alias Google + send-as + redirection Exchange (dual-delivery actif tout de suite).
3. **Attendre ~10 000 mails migrés** → mettre en pause.
4. **Lancer les 2 suivants** (idem alias + dual-delivery immédiat).
5. **Lundi 9h30** : chaque user a au moins ses 10k mails récents + tout ce qui est arrivé via dual-delivery depuis vendredi.
6. **En semaine** : rattrapage des mails historiques en arrière-plan (peu critique).

> ⚠️ **Communiquer aux users** : ne pas traiter leurs mails dans Outlook entre vendredi 18h et lundi 9h30 (cutover). Le drift one-way Outlook→Gmail est intrinsèque, non contournable sans sync bidirectionnel (hors scope).

---

## 5. Planning des lots

| Phase | Lot | Personnes | Date | Statut |
|---|---|---|---|---|
| 1 | Khalid (DSI) | 1 | 13/05 | ✅ Terminé |
| 1 | Lucianne | 1 | 19/05 | ✅ Terminé |
| 1 | Équipe DSI | 3 | 25/05 | ✅ Terminé |
| 2 | Marketing & Formation | 5 | 04/06 | ✅ Terminé |
| 3 | RH | 15 | 15/06 | ✅ Terminé |
| 3 | Finance · Compta | 6 | 22/06 | ✅ Terminé |
| 3 | Finance · ADV | 12 | 29/06 | À venir |
| 3 | Finance · CDG | 2 | 29/06 | À venir |
| 3 | Réseaux · Service clients · DR | 11 | 06/07 | À venir |
| 3 | Qualité | 3 | 06/07 | À venir |
| 4 | SRR | variable | 12/09 | — |
| 4 | Agences pilote Hassibot (Fontainebleau, Champs-sur-Marne, Saint-Maur) | variable | 21/09 | — |
| 5 | IDF EST | variable | 05/10 | — |
| 5 | IDF OUEST | variable | 12/10 | — |
| 5 | NORD NORMANDIE | variable | 19/10 | — |
| 5 | RHÔNE ALPES | variable | 26/10 | — |
| 5 | OUEST SUD OUEST | variable | 02/11 | — |
| 5 | SUD EST | variable | 09/11 | — |

---

## 6. Architecture & décisions de design non-évidentes

### 6.1 Worker in-process (polling 5 s)

- `MAX_CONCURRENT = 6` (toutes phases) · `MAX_CONCURRENT_MAIL = 2` · `MAIL_CONCURRENCY = 2` (messages parallèles par job).
- **Pourquoi ces limites basses** : l'endpoint Graph `messages/{id}/$value` (download MIME) est le plus throttlé de toute l'API. À 2 jobs × 2 msg/s on est déjà proche du plafond app-wide. Monter plus haut **réduit** le débit (cascades de 429 → throttle adaptatif jusqu'à 8s → tout le monde attend).
- **Ne pas augmenter ces constantes sans tester.**
- Le worker ne démarre **qu'en `NODE_ENV=production`** (`apps/api/src/index.ts`). En dev, la file n'est jamais traitée (volontaire).

### 6.2 Idempotence (reprise sans doublon)

- Table `migrated_messages` : une ligne par message migré (`graphMessageId` unique par migration).
- Au resume : chargement du `skipSet` (IDs déjà en success/skipped), l'itération re-parcourt tout et **skippe** les déjà-migrés.
- **Dedup secondaire par Message-ID** (`gmailFindByMessageId`) : si un mail a été déposé par le dual-delivery pendant une pause, il est détecté comme doublon et marqué success sans réimport.
- ⚠️ Ne **jamais** supprimer `migrated_messages` hors du bouton « Réinitialiser » explicite — c'est la mémoire de reprise.

### 6.3 Sémantique de la pause

- « Mettre en pause » **ne pose pas** `mailLastSyncAt`.
- **Pourquoi** : si `lastSyncAt` était posé à la pause, la relance deviendrait un delta « depuis l'heure de pause » qui zapperait tous les mails plus anciens jamais migrés → backfill historique impossible.
- Complétion **naturelle** : `lastSyncAt = syncStartedAt` → la relance manuelle suivante est un vrai delta.

### 6.4 Borne supérieure `syncStartedAt`

- Capturée avant le pré-comptage, passée comme `until` à `iterateOnelaMessages` / `countOnelaMessages` (filtre `receivedDateTime <= syncStartedAt`).
- **Pourquoi** : sans ça, l'itérateur attrape les mails arrivés via dual-delivery **pendant** le run, les compte comme « dédup », et le compteur monte sans fin (illusion d'un 100% jamais atteint).
- Ces mails sont couverts par la **synchro delta suivante** — pas perdus.

### 6.5 ⚠️ Signet de reprise — TENTÉ puis REVERTÉ (ne pas re-tenter)

- Idée : borner l'itérateur sous le plus ancien mail migré pour éviter le re-parcours.
- **Pourquoi ça a cassé** : supposait que les mails migrés forment un bloc **contigu** par `receivedDateTime`. **Faux** — Graph `/messages` n'est pas garanti trié, et les runs interrompus laissent un set non-contigu. Cas réel (Esther SIOBA) : migration marquée « terminée » à tort à 23079/64663 (36%), 41584 mails abandonnés silencieusement.
- **État actuel** : re-parcours complet **insensible à l'ordre** (skipSet). Le « no-sleep-on-skip » garde ça rapide (~40s pour repaginer les métadonnées).
- **Endpoint de réparation** : `POST /migration/:id/resume-full` → efface `mailLastSyncAt` (re-parcours complet, pas un delta) + repasse en pending, **sans** supprimer `migrated_messages`. Bouton UI « Reprise complète » sur la carte (mail). Sert à réparer une migration faussement « terminée ».

### 6.6 `/run` en mode asynchrone (202)

- Insère tous les records en `pending`, retourne **202**, puis traite Entra (create + setAttributes + groupMembership) en background **par étape**.
- **Pourquoi** : évite le timeout HTTP Azure (~230s) sur gros lots ; isole l'échec d'une étape.
- Idempotency : refuse un `/run` si une migration non-archivée existe déjà pour le même `onelaUserId`.
- Compagnon : `POST /:id/retry-provisioning` (re-joue uniquement les steps non-success).

### 6.7 Hiérarchie des labels Gmail

- **Pass 1** : 5 fetches parallèles `/mailFolders/{wellKnownAlias}` (inbox/sent/drafts/junk/archive). `deleteditems` **exclu** (Corbeille Outlook non migrée).
- **Pass 2** : fallback **par displayName** (`'boîte de réception'` → `inbox`) si pass 1 échoue (throttling Graph).
- **Pass 3** : crawl récursif ; `WELL_KNOWN_CHILD_CONFIG` décide du préfixe enfant (racine pour inbox/archive, préfixé pour sentitems).
- **Label-strip retry** : sur « Invalid label: Label_XX », retire le label fautif et retente (max 10 strips/msg, fallback `['INBOX']`). Évite la perte de message.
- Bouton « Re-labelliser » (`/relabel-mail`) corrige les labels d'une migration finie sans re-télécharger.

### 6.8 Calendrier

- **Timezone** : header `Prefer: outlook.timezone="Europe/Paris"` sur les calls Graph + `timeZone: "Europe/Paris"` côté Google. Corrige le décalage d'1h sur les récurrents (DST cassé par stockage UTC).
- **Mapping identité source→cible** : `events.import` Google exige que le propriétaire du calendrier (`@mig.onela.com`) soit organisateur **ou** participant. `buildGoogleEvent` remappe l'organizer ET la ligne participant de l'utilisateur (`@onela.com` → `@mig.onela.com`), + filet de sécurité (ajoute le owner comme participant accepté si besoin). Sans ça : erreur `participantIsNeitherOrganizerNorAttendee` (400) sur tous les events que l'user a organisés.
- **Organizer d'origine préservé** pour les réunions où l'user était juste invité (sinon ses modifs/suppressions se propageraient à tous les participants).
- **Visibilité & couleur (demande compta)** :
  - Rdv déjà privés dans Outlook (`sensitivity` private/confidential) → restent **privés**.
  - Rdv **passés** non récurrents → forcés en **privé** à la migration (séries récurrentes laissées telles quelles).
  - Tout rdv privé reçoit la couleur **Sauge/vert `#33B679`** (`colorId 2`) pour ressortir.
  - La politique Groupe « tout public » reste le défaut ; seuls les privés/passés sont touchés.
- **Non faisable depuis l'app** : recolorer automatiquement un rdv quand un user le passe en privé *après* migration → nécessiterait un Google Apps Script domaine (watch Calendar + trigger). Les réglages d'UI Calendar (1er jour de semaine, format 24h, vue par défaut) sont en **lecture seule** via l'API — seul levier indirect : langue/région du compte = France.

### 6.9 Retry des erreurs mail

- `POST /:id/retry-errors/mail` : fast-lane qui reprend les messages en error d'un compte sans relancer toute la migration. Refait `fetchMime` + import direct vers `['INBOX']` (skip la résolution de labels, souvent la cause d'origine).
- **Pourquoi** : en delta sync, les erreurs ne sont jamais retentées (leur `receivedDateTime` < `lastSyncAt`).
- Bouton ambre « Réessayer les erreurs (vers INBOX) » quand `mailFailed > 0` et migration pas en cours.

### 6.10 Annuaire ONELA partagé (étape 8)

- Import CSV (`POST /onela-contacts/import`, séparateur `;`), normalisation des numéros FR en `+33`, dédup par email.
- Exclusion des comptes techniques/test (noreply, smtp-*, automate_mft, comptes de test/service…).
- `pushContactsToUser` : crée le groupe de contacts « ONELA », liste les emails existants (idempotence), exclut l'utilisateur lui-même, `batchCreateContacts` par lots de 200.

---

## 7. Points fragiles connus

### 7.1 Le worker peut hang OU être tué par un redéploiement

- **Symptôme** : aucun log worker dans Azure, ligne en `step_*_migration='running'`, bouton Pause sans effet (`signalStop` est une variable in-memory que le worker mort/nouveau ne lit pas).
- Détecteur d'orphelins : `ORPHAN_STALE_MS = 15 min` (heartbeat 60s repousse `updatedAt`).
- **Endpoint de secours** : `POST /api/migration/:id/unstick/:phase` force la phase en `error` sans toucher au tracking → « Reprendre » repart du point d'arrêt.
- > ⚠️ **Tout redéploiement = redémarrage du conteneur = tue tous les bg jobs** (worker mail ET jobs one-shot type retry/dedup/relabel). **Ne jamais redéployer pendant qu'une migration tourne.**

Recette unstick depuis la console du navigateur :
```js
const account = (await window.msalInstance?.getAllAccounts?.())?.[0]
const t = await window.msalInstance.acquireTokenSilent({ ...window.apiLoginRequest, account })
await fetch('/api/migration/<MIGRATION_ID>/unstick/mail', {
  method: 'POST', headers: { Authorization: `Bearer ${t.accessToken}` }
}).then(r => r.json())
```

### 7.2 Throttling Microsoft Graph (tenant ONELA)

- `Mail.Read` app-only sur 53k+ mailboxes : ~4-6 req/s sur `$value`.
- Throttle adaptatif local par job (`batchDelay` 500ms→8s), **non coordonné entre jobs**.
- Lancer mail + cal + contacts × N users simultanément → cascades de 429 attendues.

### 7.3 Étapes 4 et 5 dépendent du SCIM sync

- L'alias Google et le déplacement d'OU ne marchent qu'**après** provisioning SCIM Entra → Google (5-40 min après création Entra).
- `GET /:id/check-google` interroge l'Admin SDK pour le savoir.
- Si « alias échoué après création » → attendre 5-40 min et réessayer.

---

## 8. Constantes opérationnelles

| Élément | Valeur |
|---|---|
| UPN GOH généré | `prenom.nom@mig.onela.com` (normalisation NFD + suppression non-`[a-z]`) |
| Domaine transition shared mailbox | `mig.<domaine_original>` (`TRANSITION_DOMAIN_PREFIX`) |
| Nouveau format alias | `prenom.nom@onela.com` |
| OU Google destination | `GOOGLE_ONELA_OU_PATH` (défaut `/onela.com`) |
| Timezone | `Europe/Paris` (tous les users ONELA) |
| Tenant ONELA | `ONELA_TENANT_ID` / `ONELA_CLIENT_ID` / `ONELA_CLIENT_SECRET` |
| Tenant GOH | `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` |
| Google SA (DwD) | `GOOGLE_SA_EMAIL` / `GOOGLE_SA_PRIVATE_KEY` / `GOOGLE_ADMIN_EMAIL` |

---

## 9. Endpoints utiles pour l'exploitation

| Endpoint | Usage |
|---|---|
| `POST /migration/:id/unstick/:phase` | Débloquer un worker hung sans perdre le tracking |
| `POST /migration/:id/resume-full` | Re-parcours complet (répare une migration faussement « terminée ») |
| `POST /migration/:id/retry-errors/mail` | Reprendre les mails en error vers INBOX |
| `POST /migration/:id/relabel-mail` | Corriger les labels d'une migration finie sans re-télécharger |
| `POST /migration/:id/dedupe-mail` | Purger les doublons par Message-ID dans Gmail |
| `POST /migration/:id/reset/:phase` | ⚠️ Destructif — efface `migrated_messages`, repart de 0 |
| `POST /migration/:id/retry-provisioning` | Re-joue les steps Entra non-success |
| `GET /migration/:id/errors/:phase/download` | CSV des erreurs |

---

## 10. Services externes utilisés

- **Microsoft Graph** (v1.0) : users, mailFolders, messages, calendar, contacts.
- **Exchange Online Admin REST** (`outlook.office365.com/adminapi/beta/{tid}`) : ForwardingSmtpAddress + InvokeCommand (Transport Rules).
- **Google Admin SDK Directory API** : users, aliases, groups, OU.
- **Google Groups Settings API** : `whoCanPostMessage`, `enableCollaborativeInbox`.
- **Google Groups Migration API** : import MIME historique vers groupes.
- **Gmail API** (DwD) : labels, filters, sendAs, messages.import/insert, batchModify.
- **Google People API** : contacts.
- **Google Calendar API** : events.

---

## 11. Particularités UI à connaître

- **Dashboard triable** : en-têtes de colonnes cliquables (Total / Terminés / En cours), tri par défaut sur Terminés.
- **Override cosmétique** (`MigrationDashboard.tsx`) : `DONE_OVERRIDES = { dsi: 5, formation: 3 }` affiche DSI 5/5 et Formation 3/3 comme terminés côté UI — **purement frontend, pas en DB** (tracking historique incomplet).

---

## 12. Module `sharepoint-migration` (SharePoint → Google Shared Drives)

Ajouté le **23/06/2026**. Transfère une **bibliothèque** (ou un sous-dossier) d'un site SharePoint ONELA vers un **Google Shared Drive** (Drive partagé) du Workspace OUIHELP/GOH. Module **indépendant** de la migration utilisateur, calqué sur `shared-mailbox` (worker in-process, polling 5 s, heartbeat 60 s, détection d'orphelins 15 min, pause/unstick).

> ⚠️ Le tenant Google cible côté Workspace est **OUIHELP** (admin `…@ouihelp.fr`) ; les comptes des users migrés y sont en `prenom.nom@mig.onela.com`.

### 12.1 Flux opérateur (UI `/sharepoint-migration`)

1. **URL du site** (pré-remplie : `https://onelaservices.sharepoint.com/sites/ALL-ONELA/`) → **Résoudre** (Graph renvoie le site + ses bibliothèques).
2. **Choisir la bibliothèque** (Documents, DSI, FINANCE, RH…).
3. **Cocher un ou plusieurs dossiers** à migrer (cases à cocher ; clic sur le nom = naviguer dedans). Chaque dossier coché est **recréé à la racine du Shared Drive** (avec son nom, contenu à l'intérieur). **Ne rien cocher = toute la bibliothèque** (contenu à la racine, sans wrapper). Stocké en JSON dans `selected_roots`.
3bis. **Rechercher le Shared Drive cible** par nom — il doit être **créé manuellement** au préalable dans Google Drive ; l'app ne fait que le retrouver et le sélectionner.
4. Case **« Migrer l'historique des versions »** (défaut activé ; décocher = seule la version courante, plus rapide). **Créer** → **Lancer** sur la carte déclenche le worker.

### 12.2 Prérequis d'exploitation (sinon erreurs à l'exécution)

- **App ONELA (Graph, app-only)** : permissions `Sites.Read.All` + `Files.Read.All`.
- **Service Account Google (DwD)** : scope `https://www.googleapis.com/auth/drive` autorisé dans l'Admin Console.
- **API Google Drive activée** dans le projet GCP du Service Account (projet `865836154153`) — sinon `403 « Drive API has not been used / is disabled »`.

### 12.3 Schéma DB (idempotent, créé via `ensureSchemaPatches`)

- `sharepoint_migrations` : 1 ligne par migration (site, drive, sous-dossier, Shared Drive cible, statut `pending|running|paused|success|error`, compteurs fichiers/octets).
- `sharepoint_migrated_items` : 1 ligne par item (fichier **et** dossier), `sp_item_id` unique par migration = **clé d'idempotence/reprise**. Pour un dossier success, `gd_file_id` = l'id du dossier Google (réutilisé comme parent au resume, pas de doublon).

> Les 2 tables ont été ajoutées au pattern idempotent `ensureSchemaPatches` (gardé par `tableExists`), **pas** via une migration drizzle versionnée (le dossier `drizzle/` est désynchronisé du schéma — l'app évolue par patches). Aucune table existante n'est touchée.

### 12.4 Worker — parcours et reprise

- **Pré-comptage** d'abord : BFS métadonnées (sans téléchargement) → fixe `total_items` + `total_bytes` **avant** d'écrire `migrated_items` (sinon la barre saute à ~100 %, surtout au resume). Émet aussi un **diagnostic d'attribution** dans les logs (voir §12.6).
- **Transfert** ensuite : BFS **dossiers d'abord** (créés/réutilisés) puis fichiers (3 en parallèle). Le BFS garantit que le dossier parent Google existe avant ses enfants.
- **Idempotence** : `skipSet` sur `sp_item_id` des fichiers en success ; dossiers success réutilisés via leur `gd_file_id`. Les fichiers en error sont **re-tentés** au resume.
- **Single-instance** (une migration à la fois) ; pause = `signalStopSharepoint` (vérifié entre dossiers/batches).

### 12.5 ⚠️ Pièges techniques résolus (NE PAS réintroduire)

- **Téléchargement** : `@microsoft.graph.downloadUrl` est une *annotation d'instance* que Graph **retire dès qu'un `$select` est présent**. → passer par l'endpoint **`/content`** (302 vers une URL pré-authentifiée, suivie par `fetch` ; undici ne propage pas `Authorization` cross-origin, voulu).
- **Lecture du corps** : lire via **`res.arrayBuffer()`** sur la réponse Graph. **Jamais** `new Response(res.body).arrayBuffer()` → `« Response body object should not be disturbed or locked »` sur quasi tous les fichiers. L'upload Google se fait avec un **Buffer** (rejouable par undici), pas un flux.
- **Gros fichiers** : garde-fou `MAX_FILE_BYTES = 300 Mo` → fichier **ignoré** (`skipped_items`, statut d'item `skipped`, **pas** une erreur) avec mention « à transférer manuellement » (évite l'OOM — on bufferise ×3 en parallèle — et les timeouts de 10 min type backup `.pst`). La migration finit en `success` s'il n'y a **aucun vrai échec** ; la carte sépare erreurs (rouge) et ignorés (ambre).

### 12.6 Métadonnées préservées (comme BitTitan)

- **Dates** : `createdTime` + `modifiedTime` posés à la création + **PATCH `modifiedTime` de sécurité** après upload (au cas où la finalisation du contenu le repousse à « maintenant »). → la colonne « Date de modification » de Drive reflète la vraie date SharePoint.
- **« Modifié par » fidèle** = upload **en usurpant l'auteur** (impersonation DwD du compte `prenom.nom@mig.onela.com`), **pas** une métadonnée (on ne peut pas falsifier l'acteur dans un Shared Drive). Mécanique par fichier :
  1. résoudre l'auteur → compte Google via la table `migrations` : **email** (`onelaEmail`/`onelaUpn`) **puis nom** (`onelaDisplayName`). Le fallback par nom est **indispensable** : Graph omet souvent l'email dans `lastModifiedBy`/`createdBy` et ne laisse que le displayName ;
  2. ajouter l'auteur comme **membre temporaire** (writer) du Shared Drive (obligatoire pour y écrire en tant que lui) ;
  3. uploader en l'usurpant ;
  4. en **fin de run**, retirer les membres ajoutés (l'attribution « modifié par » **persiste** après le retrait).
- **Repli admin** (le fichier passe, « modifié par » = compte de migration) si : auteur non mappé, « Compte système » (pas d'email ni de personne), ajout de membre échoué, ou upload usurpé échoué.
- **Diagnostic** au pré-comptage (logs) : `attribution prévue: X/Total à leur auteur, Y en repli admin` + la liste des auteurs en repli — permet de distinguer « pas encore migrés » (normal) d'un éventuel souci de matching.

### 12.7 Historique des versions (option `migrate_versions`, défaut activé)

- Rejoue l'historique : le fichier est créé depuis la **version la plus ancienne**, puis chaque version suivante est empilée comme **révision Drive** (`keepRevisionForever=true`).
- **Attribution par version** : créé par = plus ancien auteur, modifié par = dernier ; chaque révision usurpée par son auteur (`listItemVersions` fournit `lastModifiedBy` par version). `modifiedTime` final = dernière version.
- Repli sur la version courante si l'API `/versions` échoue ou ≤ 1 version. Garde-fou taille appliqué **par version**.
- ⚠️ **Limite Drive** : la date d'une **révision** reflète l'instant de l'upload (non inscriptible) ; seul le `modifiedTime` global du fichier est réglé. Contenu + ordre des versions préservés et restaurables.
- ⚠️ Migrer les versions **multiplie** le volume téléchargé/uploadé (≈ × nombre de versions) → décocher pour un transfert rapide. Le compteur d'octets/la barre restent calés sur la taille de la version courante.

### 12.8 Limites v1 assumées (→ phases suivantes)

- **Dossiers** créés par le compte admin (pas d'attribution d'auteur).
- **Permissions SharePoint** non migrées — décision : **remise à plat des droits avec les responsables de service** (pas un copier-coller des ACL SharePoint).

### 12.9 Synchro delta (stratégie de bascule)

**Pourquoi.** Débits mesurés en août 2026 : ~24 Go/h **mais seulement ~2 470 fichiers/h**. C'est le nombre de fichiers qui commande, pas le volume — chaque fichier coûte 4-5 allers-retours API incompressibles.

| Dossier | Fichiers | Taille | Moyenne / fichier | Durée |
|---|---|---|---|---|
| Contrôle de gestion | 29 654 | 293 Go | ~10 Mo | ~12 h |
| ADV | 158 519 | 196 Go | ~1,3 Mo | ~30-60 h estimées |

L'ADV est **plus petit en volume mais plus long à migrer** que le CDG. Conclusion : **la bascule complète en un seul week-end (62 h) n'est pas jouable.**

**La méthode.** Pré-migrer maintenant, en semaine, sans contrainte → passes delta hebdomadaires → dernière passe delta courte le jour J. Le week-end sert à **figer**, pas à transférer.

**Comment ça marche.** Relancer une migration terminée déclenche une passe delta (bouton **« Synchroniser (delta) »**). Pour chaque fichier déjà transféré, on compare le `lastModifiedDateTime` de Graph à une date de référence :

- **inchangé** (cas massivement majoritaire) → sauté, coût ≈ un appel de listage partagé entre 1 000 items ;
- **modifié** → nouvelle **révision** sur le `gd_file_id` existant (jamais un second fichier : cela dupliquerait et casserait les liens partagés), puis `modifiedTime` remis à jour ;
- **absent** → migré normalement.

**Date de référence** = `sp_last_modified` (relevée au moment du transfert), ou à défaut `created_at` de la ligne pour les fichiers migrés avant l'ajout de la colonne. Ce repli est une borne sûre — un fichier modifié *avant* qu'on le copie est forcément déjà à jour — et il évite de re-télécharger les 293 Go déjà migrés du CDG.

⚠️ Une passe delta **parcourt quand même toute l'arborescence Graph** pour comparer les dates. Sur l'ADV, compter ~30-60 min de balayage même si rien n'a bougé, plus le transfert du delta réel.

**Compteurs et vérification d'une passe.**

- `updated_items` = fichiers **déjà présents** dont le contenu a changé (affiché « N mis à jour »). Un fichier **créé** depuis la passe précédente n'entre PAS dans ce compteur : il est compté dans `migrated_items`.
- `scanned_items` = fichiers parcourus par le run. **Indispensable en passe delta** : la barre en octets y est à 100 % dès la première seconde (tout est déjà migré), donc seule la barre de parcours dit où en est réellement le run. Une estimation de fin est extrapolée du rythme de parcours observé.
- Bouton **« Voir les changements »** (`GET /:id/changes`) : liste séparée des **nouveaux fichiers** et du **contenu mis à jour** de la dernière passe, avec export CSV (BOM UTF-8 pour Excel). Discriminant : `synced_at >= startedAt` du run = touché par cette passe ; parmi eux, `created_at >= startedAt` = nouveau, sinon = mis à jour. Réponse plafonnée à 500 par catégorie (les totaux restent exacts) — une première migration a des dizaines de milliers de « créés ».

### 12.10 Libellé libre

Champ `label` (facultatif, 200 car.) saisi à la création ou modifié après coup via l'icône crayon sur la carte (`PATCH /:id`). Il devient le **titre de la carte** ; vide = repli sur le nom du Shared Drive (comportement d'origine).

Quand un libellé est affiché, le Drive cible passe en sous-titre (`→ Finance · ALL-ONELA / Documents / …`) — sinon on perdrait l'information de destination.

Purement cosmétique : aucun effet sur le transfert ni sur l'idempotence.

### 12.11 Archivage des migrations terminées

Même convention que le module `migration` (colonne `archived` en `int`, 0/1). Bouton **Archiver** sur toute migration non active ; l'historique est une section repliée, chargée seulement à l'ouverture.

Deux garde-fous, parce qu'une migration archivée **sort du polling du worker** :

- on refuse d'archiver un run `running`/`pending` (409) — il continuerait en arrière-plan sans être visible nulle part ;
- on refuse de relancer une migration archivée (409, et le bouton est masqué) — elle resterait en `pending` pour toujours sans que rien ne la traite.

Archiver ne supprime rien : ni le Shared Drive, ni les lignes `sharepoint_migrated_items`. Une migration désarchivée reprend sa synchro delta exactement où elle en était.

### 12.12 🔙 Retour arrière (rollback)

**Point de retour connu-bon** : tag Git `stable-2026-08-12-avant-delta` (commit `fff2a12`) — état où toutes les migrations (mail, boîtes partagées, SharePoint, comptes) sont opérationnelles en prod.

Voir ce qui a changé depuis :

```bash
git log --oneline stable-2026-08-12-avant-delta..main
```

**Annuler une livraison fautive** — toujours par `revert`, jamais par `reset`/force-push sur `main` (le déploiement Azure suit `main`) :

```bash
git revert -m 1 <sha-du-merge-commit> && git push
```

Le push redéclenche les deux workflows et redéploie l'état précédent en ~5 min.

**Côté base de données, rien à défaire.** Toutes les évolutions de schéma passent par `ensureSchemaPatches()` et sont **strictement additives** (nouvelles colonnes avec `DEFAULT`, nouvelles tables). Une version antérieure du code ignore simplement les colonnes qu'elle ne connaît pas. Ne **jamais** écrire de `DROP COLUMN` dans les patches : c'est ce qui rendrait un retour arrière destructeur.

**Côté données déjà migrées** : un revert ne supprime rien dans Google Drive. Les tables `sharepoint_migrated_items` gardent la trace de ce qui est passé, donc une reprise après retour arrière reste idempotente (les fichiers déjà migrés sont sautés). Si l'on veut vraiment repartir de zéro sur un Drive : vider le Shared Drive **et** supprimer la migration dans l'UI — sinon les fichiers seront considérés comme déjà transférés.

**Après tout redéploiement** : les workers in-process sont tués. Les migrations restées en `running` doivent être débloquées (bouton **Débloquer**) puis relancées.

### 12.13 Endpoints

| Endpoint | Usage |
|---|---|
| `GET /sharepoint-migration/resolve-site?url=` | URL de site → site + bibliothèques |
| `GET /sharepoint-migration/browse?driveId=&itemId=` | Naviguer dans une bibliothèque |
| `GET /sharepoint-migration/search-drives?q=` | Rechercher un Shared Drive Google par nom |
| `POST /sharepoint-migration` · `GET /history` · `GET /:id` | Créer / lister / détail |
| `POST /:id/run` · `/:id/pause` · `/:id/unstick` | Lancer-reprendre / pause / débloquer un worker hung |
| `GET /:id/errors` · `GET /:id/changes` | Erreurs détaillées / changements de la dernière passe |
| `PATCH /:id` | Renommer (libellé libre ; vide = nom du Drive) |
| `POST /:id/archive` · `/:id/unarchive` · `DELETE /:id` | Archiver / désarchiver / supprimer le suivi |

### 12.14 Services externes ajoutés

- **Microsoft Graph (Sites/Drives)** : `/sites`, `/drives`, `/items/{id}/children`, `/items/{id}/content`, `/items/{id}/versions` (+ `/versions/{vid}/content`).
- **Google Drive API v3** (DwD) : `drives` (recherche Shared Drives), `files` (création dossiers, upload résumable, révisions via PATCH `keepRevisionForever`, `modifiedTime`), `permissions` (membre temporaire pour l'impersonation). `supportsAllDrives=true` partout.

---

## 13. Module `accounts` (Création de comptes — onboarding nouvel arrivant)

Ajouté le **01/07/2026**. Provisionne un **nouvel arrivant** ONELA de bout en bout. Réutilise les primitives du module migration (création GOH, attributs, OU, alias, send-as) et ajoute la création d'un **objet de routage léger** côté Exchange ONELA. Module indépendant, provisioning en background (fire-and-forget après réponse `202`).

> Ajouté à la table des modules (§2). Route `/accounts`, permissions `accounts:read` / `accounts:write` (rôles `it_team` + `admin`).

### 13.1 Décision d'architecture (le « pourquoi ONELA »)

Pendant la migration, `onela.com` reste un domaine **autoritatif sur Exchange Online (tenant ONELA)** : tout mail entrant vers `prenom.nom@onela.com` frappe Exchange en premier et **bounce** s'il n'existe aucun objet destinataire (Exchange ne relaie pas vers Google tout seul). Il faut donc créer *quelque chose* côté ONELA — mais **pas** une mailbox complète.

Pour un nouvel arrivant **Google-native dès J1** (boîte vide, rien à migrer), on crée un **MailContact** léger :
- `ExternalEmailAddress` (targetAddress) = `prenom.nom@mig.onela.com` → route vers Google ;
- `EmailAddresses` primaire = `SMTP:prenom.nom@onela.com` → adresse acceptée par l'org.

Résultat : entrant `@onela.com` → résolu sur le contact → redirigé vers `mig.onela.com` → Google. **Zéro licence M365, zéro mailbox, zéro compte AAD, rien à décommissionner.**

> **MailUser écarté** : en Exchange Online, `New-MailUser` impose `-MicrosoftOnlineServicesID` + `-Password` → crée un compte AAD login-capable dans le tenant ONELA. Trop lourd pour du routage pur. Pour basculer sur MailUser si les conventions du tenant l'exigent : remplacer `New-MailContact`/`Set-MailContact` dans `onelaRoutingService.ts`.

### 13.2 Flux (étapes tracées)

| # | Étape | Détail |
|---|---|---|
| 1 | `stepCreateGoh` | Création compte GOH/Ouihelp `prenom.nom@mig.onela.com` (attributs complets : service/trigramme, poste, adresse siège/agence, `usageLocation=FR`, `preferredLanguage=fr-FR`). |
| 2 | `stepSetAttributes` | `extensionAttribute10` (`@onela.fr`) + `11` (`@onela.com` = `mail`) ; **manager** via Graph `manager/$ref` (non bloquant si le manager n'existe pas encore dans GOH). |
| 3 | `stepOnelaRouting` | **MailContact** Exchange ONELA (cf. §13.1) via `InvokeCommand` (`New-MailContact` / `Set-MailContact`). Idempotent (`Get-MailContact` d'abord). |
| 4 | `stepGoogleProvision` | Attente du **SCIM** : polling `googleUserExists` (60 s × 45 ≈ 45 min). |
| 5 | `stepOuMove` | Bascule **automatique** sur l'OU `/onela.com` (`GOOGLE_ONELA_OU_PATH`). |
| 6 | `stepLicense` | **Attribution licence Google** (`assignLicense`, License Manager) — l'auto-attribution par OU n'étant plus active. `skipped` si aucune licence sélectionnée. Non bloquante (relançable). |
| 7 | `stepNewFormat` | Alias `prenom.nom@onela.com` (`addGoogleAlias`, 409 ignoré). Le compte **reçoit** dès ce succès. |
| 8 | `stepSendAs` | `send-as` par défaut (`ensureSendAs` / `setSendAsAsDefault`), **étape séparée** (retry ~3 min : Gmail refuse tant que la mailbox n'est pas initialisée). Non bloquante. |
| 9 | `stepContactsOnela` | Import de l'annuaire ONELA (`onela_contacts`) dans les contacts Google (groupe « ONELA », People API, idempotent). `skipped` si annuaire vide. |
| 10 | `stepDelegations` | **Délégations Gmail** : le nouvel arrivant devient délégué des **boîtes partagées déjà migrées** sélectionnées (`ensureGmailDelegate(boîte, prenom.nom@mig.onela.com)`, idempotent, retry transitoire, non bloquant par boîte). `skipped` si aucune boîte. **Pré-cochage auto** : la boîte de l'agence (`agencies.mailbox`) ou les boîtes du service (`SERVICE_SHARED_MAILBOXES`) si déjà migrées. |

- **Étapes 1-3** = `provisionBackground` (fire-and-forget après `202`). **4-10** = `finalizeGoogleBackground`, enchaîné automatiquement.
- **Licence Google** : choisie au formulaire (`GET /migration/license-skus` pour les SKU dispo), attribuée à l'étape 6. Attribution/ré-attribution manuelle aussi via `POST /accounts/:id/assign-license` (bouton sur la carte, utile pour les comptes créés sans licence). Colonnes `step_license`/`license_product_id`/`license_sku_id`/`license_sku_name`/`license_error`.
- **Boîtes partagées délégables** : `GET /accounts/shared-mailboxes` liste les migrations shared-mailbox en mode `account`, créées (`stepCreateAccount=success`), non archivées. On délègue leur **adresse primaire Google** (`targetUserEmail`). Le rapprochement se fait sur `agencies.mailbox` (agence) ou `SERVICE_SHARED_MAILBOXES`/`mailboxesForService` (service) vs `onelaEmail`/alias de la boîte migrée. Les boîtes (agences + services) sont fournies dans `AGENCY_MAILBOXES`/`SERVICE_SHARED_MAILBOXES` ; `agencies.mailbox` est **seedé et backfillé** depuis `AGENCY_MAILBOXES` (idempotent, n'écrase pas une saisie).
- **Robustesse** : le poller SCIM est un background in-process → un **redéploiement le tue** (comme les workers de migration). Fallback : le panneau **« Terminer la création »** (`POST /:id/finalize-google`) reprend 4-10. Ce POST accepte en option `{ licenseSkuId, delegateMailboxes }` pour **appliquer licence + délégations après coup** (comptes créés avant l'ajout de ces étapes : les étapes concernées sont forcées à `pending`). Bouton **« Relancer le provisioning »** (`POST /:id/retry`) rejoue 1-3.
- **Partie locale (`prenom.nom`)** : `normalizeNamePart` **conserve le tiret** des prénoms/noms composés, côté serveur (adresse GOH `prenom.nom@mig.onela.com` + ext10 `@onela.fr`) comme côté formulaire (alias `@onela.com`) — « Jean-Pierre » → `jean-pierre`, les deux adresses restent identiques.
- **UI historique** : la page n'affiche que les **5 derniers** comptes ; les autres sont repliés sous « Anciens comptes (N) » (même principe que l'historique des migrations).

### 13.3 Schéma DB

- Table `account_creations` (1 ligne par onboarding), ajoutée via le pattern idempotent `ensureSchemaPatches` (gardé par `tableExists`), **pas** de migration drizzle versionnée. Clé unique sur `goh_upn` (idempotence : refuse un 2ᵉ onboarding pour le même compte).

### 13.4 Données de référence

Portées de l'ancienne app interne (`create_user`) dans `packages/shared/src/types/accounts.ts`, exportées comme **valeurs** (pas seulement des types) : `ONELA_SERVICES` (16 services siège), `ONELA_AGENCIES` (66 agences : trigramme = `department`, région = `state`, adresse/CP/ville), `AGENCY_JOB_TITLES`, `HEAD_OFFICE` (Boulogne-Billancourt).

### 13.5 ⚠️ Prérequis d'exploitation (à valider en prod)

- **App reg ONELA** : droit d'écriture Exchange (`Exchange.ManageAsApp` + rôle *Recipient Management* sur le SPN) pour `New-MailContact`. Confirmé en place côté ONELA.
- **1ʳᵉ création à tester** : que `prenom.nom@onela.com` (domaine autoritatif) soit accepté comme adresse d'un MailContact et route bien vers `mig.onela.com` ; que le passage d'`EmailAddresses` en tableau JSON via `InvokeCommand` fonctionne. Non testable hors tenant live.
- **Licence Google Workspace** : pour que le nouvel arrivant ait Gmail, l'OU `/onela.com` (ou un groupe) doit **auto-attribuer** une licence côté Google — config Workspace, hors app.
- `forceChangePassword` s'applique au compte **Entra GOH** (l'auth Google peut être SSO/séparée).

### 13.6 Endpoints

| Endpoint | Usage |
|---|---|
| `GET /accounts/search-managers?q=` | Autocomplétion manager (recherche tenant GOH) |
| `POST /accounts` · `GET /history` · `GET /:id` | Créer (202) / lister / détail |
| `POST /:id/finalize-google` | Reprendre la finalisation Google (SCIM → OU → alias) |
| `POST /:id/retry` | Rejouer le provisioning (étapes 1-3 en erreur) |
| `DELETE /:id` (`?purgeRouting=1`) | Supprimer le suivi (+ le MailContact ONELA si `purgeRouting`) |

---

## 14. Module `shared-mailbox` (Boîtes partagées → compte Google + délégations)

Refondu le **31/08/2026**. Une boîte aux lettres partagée Exchange devient un **compte Google classique** (licence **Business Plus**), et les personnes du service y accèdent par **délégation Gmail**.

### 14.1 Pourquoi ce changement (l'ancien mode « Google Group »)

La v1 archivait la BAL dans un **Google Group** pour ne pas consommer de licence. En usage réel, c'est inexploitable pour les collaborateurs ONELA : pas de vraie boîte, pas de brouillons partagés, pas de dossiers, ergonomie très éloignée d'Outlook — d'où les contournements (libellé + filtre + send-as chez chaque membre) qui ne convainquaient pas non plus.

Le mode `account` restitue exactement ce que les utilisateurs avaient : la boîte apparaît dans le sélecteur de compte Gmail, avec lecture, réponse, envoi et brouillons. Coût : une licence Business Plus par BAL — arbitrage assumé.

Les migrations déjà réalisées restent en mode `group` (colonne `mode`), consultables et relançables ; le mode groupe n'est **plus proposé à la création**.

### 14.2 Cible et adressage (le piège à connaître)

Même convention que les comptes nominatifs :

| | Exchange (source) | Google (cible) |
|---|---|---|
| BAL partagée | `compta@onela.com` | primaire `compta@mig.onela.com` + alias `compta@onela.com` |
| Personne | `pnom@onela.com` | primaire `prenom.nom@mig.onela.com` + alias `prenom.nom@onela.com` |

**Les deux identités n'ont aucune adresse en commun.** L'API de délégation Gmail exige l'adresse **primaire** Google : l'app résout donc `pnom@onela.com` → le compte Google via la table `migrations` (mapping établi lors de la migration de la personne), puis `account_creations`, puis en dernier recours l'annuaire Google (si l'adresse ONELA y existe comme alias). Une personne non encore migrée ressort « compte Google non retrouvé » : elle s'ajoute à la main plus tard.

**Depuis la bascule onela.com (décembre 2026), l'adresse primaire est `prenom.nom@onela.com`** — le tableau ci-dessus décrit l'état d'avant. Les `gohUpn` stockés en base pointent encore sur `@mig.onela.com` : passés tels quels à l'API de délégation, ils repartaient en **400**. Toutes les adresses qui servent à déléguer (la boîte partagée comme ses délégués) traversent donc `currentGooglePrimary` (`delegateService.ts`), qui n'interroge l'annuaire que pour les adresses restées sur le domaine de transition — l'annuaire renvoie l'adresse principale actuelle même interrogé par une ancienne. L'adresse résolue est réécrite en base au premier « Réappliquer » réussi. Ne pas « corriger » les mappings à la main : l'annuaire fait foi.

L'adresse primaire étant déjà sur `mig.onela.com`, le **dual delivery** vise directement cette adresse (pas d'alias de routage à poser, contrairement au mode groupe).

### 14.3 Séquence

1. **Compte Google** — création directe via Admin SDK Directory (`users.insert`), mot de passe aléatoire jamais communiqué (personne ne s'y connecte), OU `GOOGLE_SHARED_MAILBOX_OU_PATH` (défaut : celle des users ONELA). Idempotent.
2. **Licence Business Plus** — deux voies. **Depuis l'app** (`POST /:id/assign-license`, License Manager API) : le SKU choisi est posé immédiatement sur le compte. Ou **hors application** (OU à licence automatique, console admin), auquel cas le bouton **« Licence déjà attribuée »** vérifie `isMailboxSetup` avant de valider l'étape. Le worker s'arrête ici (`step_mail_import = 'skipped'`) tant que l'étape n'est pas validée : sans Gmail provisionné, l'import échouerait avec des erreurs illisibles.
   **Aucune des deux voies ne démarre l'import** — le départ est le bouton « Lancer », toujours. On prépare couramment plusieurs boîtes (compte + licence) plusieurs jours à l'avance pour ne lancer les migrations qu'au créneau choisi ; enchaîner automatiquement sur l'attribution lançait des migrations non souhaitées.
3. **Alias + « Envoyer en tant que »** — alias `@onela.com` posé sur le compte, identité send-as créée et marquée **par défaut** (les réponses partent avec l'adresse historique du service). Non bloquant : rejouable via un bouton.
4. **Dual delivery** — transport rule Exchange `BlindCopyTo` → adresse primaire du compte (posée automatiquement, rejouable).
5. **Import mail** — Exchange → Gmail, **dossiers convertis en libellés**, dédup par `Message-ID`, reprise idempotente (`shared_migrated_messages`), delta via `mail_last_sync_at`. Exactement le traitement d'un utilisateur nominatif (mêmes helpers `mailService`). **Interruptible** : voir 14.4.
6. **Délégations Gmail** — posées sur chaque délégué de `shared_mailbox_delegates`. Rejouable ; ajout/retrait possible à tout moment depuis la carte.

### 14.4 Pause et reprise de l'import

`POST /:id/pause` pose un signal en mémoire que le worker relit **entre deux lots** : l'import s'arrête sur une frontière propre, écrit `step_mail_import = 'paused'` et **laisse `mail_last_sync_at` inchangé**. C'est le point clé — avancer ce repère transformerait la reprise en delta qui sauterait tout l'historique non encore importé.

`POST /:id/resume` repasse simplement la ligne en `pending`. La reprise **reparcourt** les métadonnées Graph, mais le `skipSet` (construit depuis `shared_migrated_messages`) écarte tout ce qui est déjà importé : aucun MIME n'est retéléchargé, aucun appel Gmail n'est refait, la reprise attaque donc réellement au point d'arrêt. Le re-parcours de métadonnées est volontairement sans tempo (pas de `sleep` sur un lot entièrement sauté), sinon rebalayer une boîte déjà migrée prendrait des heures.

Trois détails qui comptent :

- Une migration en pause **sort du polling** (le worker ne ramasse que `pending`) et reste **archivable** — contrairement à un import en cours.
- `'paused'` n'est **pas** dans `StepStatus` mais dans `MailImportStatus` (`StepStatus | 'paused'`), et seule la colonne `step_mail_import` porte la valeur. Les étapes atomiques (compte, alias, délégations) ne se mettent pas en pause, et l'union restreinte évite de propager le cas à tous les badges de l'app. En base, la valeur est ajoutée par un patch d'enum vérifié dans `ensureSchemaPatches()` (additif : aucune valeur existante n'est retirée).
- La **reprise ciblée des erreurs** est bloquée pendant une pause : elle recalculerait l'état final de l'étape depuis la base et effacerait la pause alors que le balayage n'est pas terminé. Ce n'est pas une perte — « Reprendre » rejoue les erreurs, le delta étant désactivé dès qu'il en reste une.

### 14.5 Prérequis d'exploitation

- **Scopes DwD** (Google Admin Console) : `admin.directory.user` (création du compte, alias), `apps.licensing` (attribution de licence depuis l'app), `gmail.settings.sharing` (send-as), `gmail.settings.basic`, `https://mail.google.com/` (import). Tous sauf le premier sont déjà en place pour la migration classique.
- **Délégations Gmail — les deux scopes sont nécessaires** (constaté en prod le 02/09/2026, non documenté par Google) : sur `settings/delegates`, le **`list` n'accepte que `https://mail.google.com/`** (403 `insufficient authentication scopes` avec `gmail.settings.sharing`) et le **`create` fait l'inverse** — `mail.google.com` refusé, `gmail.settings.sharing` accepté. Aucun des deux seul ne suffit ; l'app essaie les deux dans l'ordre et mémorise celui qui passe pour chaque appel. Les deux doivent donc être autorisés en DwD. Si aucun ne passe, l'erreur nomme les scopes à ajouter.
- **⚠️ Réglage console indispensable — sinon les délégations sont invisibles** : Admin → Apps → Google Workspace → Gmail → Paramètres utilisateur → **Délégation de messagerie** → « Autoriser les utilisateurs à déléguer l'accès à leur boîte aux lettres ». Il s'applique à l'OU du compte qui **délègue** (donc celle des BAL partagées, `onela.com`), pas à celle du délégué. Désactivé, l'API répond `verification=accepted`, l'app affiche « success »… et **Gmail masque purement et simplement la délégation** (« Les délégations existantes sont masquées lorsque cette fonctionnalité est désactivée ») : rien dans le sélecteur de compte, et `mail.google.com/mail/b/<bal>/` retombe sur la boîte du délégué. Symptôme trompeur : tout est vert côté app.
  - Contrepartie : l'activer sur l'OU `onela.com` autorise aussi les collaborateurs ONELA à déléguer leur propre boîte. Pour l'éviter, créer une sous-OU dédiée aux BAL et pointer `GOOGLE_SHARED_MAILBOX_OU_PATH` dessus.
  - Sur le même écran, préférer « **Afficher le titulaire du compte uniquement** » : sinon les réponses envoyées depuis la BAL exposent l'adresse nominative de l'agent au destinataire.
- **Accès délégué** : aucune connexion. La boîte apparaît dans le menu avatar du délégué, ou via `https://mail.google.com/mail/b/<adresse-primaire-de-la-bal>/`. « Ajouter un compte » **échoue nécessairement** (`accounts.google.com/a/<domaine>/acs` → « Adresse e-mail incorrecte ») : le compte étant créé nativement dans Google, il n'a pas d'identité SSO côté Entra.
- **Plafond de délégations — il porte sur la boîte, pas sur le délégué, et il ment sur les comptes neufs** : un ajout refusé avec `400 Delegator user cannot have any more delegates` désigne la **boîte déléguée**, jamais le compte ajouté (qui passe sans problème sur une autre boîte). Google documente **25 délégués** par compte ; observé en prod le 30/09/2026 sur `tierspayeurs`, le refus est tombé **dès 10 délégations posées**, sur une boîte créée le jour même — comportement connu sur les comptes fraîchement provisionnés, rapporté jusque sur des tenants Enterprise Plus, et qui **se débloque seul après quelques heures**. Donc : en dessous de 25, ne pas élaguer, attendre et cliquer « Réappliquer » (idempotent, ne repose que les manquantes). Le panneau affiche le nombre réellement posé côté Google (`GET /:id/delegates/live`), qui inclut les délégations ajoutées hors app.
- **Délégation Gmail** : nécessite une édition qui la supporte (Business Plus convient) et des comptes du **même domaine** — c'est le cas, tous les comptes sont primaires sur `mig.onela.com`. Si un délégué venait d'un autre domaine du Workspace, activer la délégation inter-domaines en console.
- **App reg ONELA** : `Exchange.ManageAsApp` + rôle *Recipient Management* — déjà requis pour les transport rules ; sert aussi à `Get-MailboxPermission` (pré-remplissage des délégués).
- La **suppression** d'une migration dans l'UI n'efface que le suivi : compte, licence et délégations restent en place.

### 14.6 Endpoints

| Endpoint | Usage |
|---|---|
| `GET /shared-mailbox/search?q=` | Lister les BAL partagées Exchange |
| `POST /shared-mailbox` · `GET /history` | Créer (mode `account`) / lister |
| `POST /:id/run` · `DELETE /:id` | Lancer / resynchroniser · supprimer le suivi |
| `POST /:id/pause` (`/:id/stop`) · `POST /:id/resume` | Mettre en pause (arrêt à la fin du lot, `step_mail_import = 'paused'`) / reprendre au point d'arrêt — voir 14.4 |
| `POST /:id/archive` · `/:id/unarchive` | Ranger dans l'historique / réactiver — une migration archivée sort de la liste active **et** du polling du worker, et `/run` la refuse |
| `GET /:id/account` | État du compte Google (existence, OU, alias, boîte Gmail prête) |
| `POST /:id/assign-license` | Attribuer une licence au compte (`productId` + `skuId`, License Manager). Ne lance pas l'import |
| `POST /:id/license-ack` | Acquitter une licence posée hors app (vérifie `isMailboxSetup`). Ne lance pas l'import |
| `POST /:id/alias-send-as` | (Re)poser alias + « Envoyer en tant que » par défaut |
| `GET /:id/delegate-candidates` | Candidats issus du FullAccess Exchange, résolus en comptes Google |
| `GET /google-users/search?q=` | Recherche annuaire Google (ajout manuel d'un délégué) |
| `POST /:id/delegates` · `DELETE /:id/delegates/:delegateId` · `POST /:id/delegates/apply` | Ajouter / retirer / réappliquer les délégations |
| `GET /:id/delegates/live` | Délégations réellement posées côté Gmail |
| `GET /:id/errors` · `POST /:id/retry-errors` | Détail des messages en échec / reprise ciblée (202) — ne rejoue que les lignes en erreur, là où « Resynchroniser » reparcourt toute la boîte |
| `GET`/`POST`/`DELETE /:id/dual-delivery` | Transport rule BCC |
| `POST /:id/group/*` · `/:id/members/*` | Réglages **legacy** (refusés si `mode = 'account'`) |
