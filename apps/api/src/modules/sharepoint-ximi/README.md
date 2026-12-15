# Module `sharepoint-ximi` — Migration SharePoint ONELA → Ouihelp

Recopie les **sites d'agence** du tenant SharePoint ONELA vers des sites
équivalents du tenant Ouihelp, et produit le **tableau de mappage** remis à Ximi
pour qu'ils repointent les URL dans leur application.

Module indépendant de `sharepoint-migration` (qui, lui, va vers Google Drive) :
son propre worker, sa propre UI, ses propres tables.

## Ce qu'il fait

1. **Liste** les sites du tenant ONELA et déduit l'agence de chacun (référentiel
   `ONELA_AGENCIES`).
2. **Retrouve** le site Ouihelp identique (même URL, sinon même titre s'il est
   unique) ou laisse l'opérateur le chercher. La création d'un site
   (`/_api/SPSiteManager/create`) reste possible s'il n'existe pas.
3. **Remet les groupes de sécurité**, ajoutés au groupe SharePoint « Membres » du
   site. Liste proposée : export des droits DSI, sinon table des agences, sinon
   groupes lus sur la bibliothèque ONELA. Elle est modifiable avant lancement.
4. **Pré-migre** tout le contenu (énumération complète).
5. **Synchronise** ensuite en delta : ajouts, modifications, **suppressions**,
   **renommages** et **déplacements**.
6. **Exporte** le mappage ONELA ↔ Ouihelp en CSV.

## Transfert vers un site existant

- Le contenu et les droits déjà en place sont **conservés** ; les nôtres s'y
  ajoutent. Un dossier « Clients » / « Intervenants » dont l'héritage était déjà
  cassé garde donc ses attributions d'origine : à vérifier à la main.
- Fichier homonyme : même date → rattaché sans transfert ; source plus récente →
  remplacé (l'ancienne version reste dans l'historique) ; version Ouihelp plus
  récente → conservée et listée dans les éléments ignorés.
- Dossier supprimé côté ONELA : seuls les éléments migrés sont retirés, le dossier
  reste s'il contient autre chose.
- Si un dossier sensible ne peut pas être restreint, le transfert **ne démarre
  pas**.
- Le contenu des groupes SharePoint source (« Membres de … ») n'est pas lisible
  par Graph : pour un site hors plan, l'écran le signale.

## Pourquoi le delta est complet ici (et pas dans le module Drive)

La cible étant SharePoint, la source peut être parcourue avec
`GET /drives/{id}/root/delta`. Cette API renvoie les items supprimés (facette
`deleted`) et les changements de `parentReference` / `name`. Le module Drive, qui
compare des dates de dernière modification, ne peut voir ni les suppressions ni
les déplacements — c'est sa limite documentée, et c'est celle que ce module lève.

Le **jeton delta** n'est enregistré qu'à la fin d'une passe complète non
interrompue. Une passe mise en pause repart d'une énumération complète, qui est
idempotente grâce à `ximi_migrated_items` : jamais un jeton qui ferait sauter des
changements non appliqués.

## Prérequis (sinon erreurs à l'exécution)

**App Entra ONELA** (déjà en place pour `sharepoint-migration`) :
`Sites.Read.All`, `Files.Read.All` (application).

**App Entra Ouihelp** :

| Permission | API | Pour quoi |
|---|---|---|
| `Sites.ReadWrite.All` | Microsoft Graph | créer dossiers/fichiers, déplacer, supprimer |
| `Group.Read.All` | Microsoft Graph | résoudre les groupes dynamiques par nom |
| `Sites.FullControl.All` | SharePoint | `SPSiteManager/create` + groupes de permission |

⚠️ **Un certificat est obligatoire.** SharePoint REST refuse les jetons app-only
obtenus avec un secret client (« Unsupported app only token »). Le module signe
donc une assertion JWT RS256 : il faut téléverser un certificat sur l'app Entra
Ouihelp et renseigner `OUIHELP_SP_CERT_KEY` (clé privée PEM) +
`OUIHELP_SP_CERT_THUMBPRINT` (empreinte SHA-1). Le secret client reste utilisé
pour Graph — les deux coexistent sans problème.

**Groupes dynamiques** : ils doivent exister **sur le tenant Ouihelp** avec le
nom exact `ONELA - SG-DYN-AG-<TRIGRAMME>` (motif surchargeable par
`XIMI_DYNAMIC_GROUP_PATTERN`). Un groupe introuvable ne bloque pas le transfert :
l'étape passe en erreur, visible sur la carte, et se rejoue seule via
« Réappliquer les droits ».

## Variables d'environnement

Voir `apps/api/.env.example`, section « Module Migration SharePoint Ximi ».
Les réglages de débit et de mémoire (`SHAREPOINT_MEM_BUDGET_MB`,
`SHAREPOINT_STREAM_THRESHOLD_MB`, `SHAREPOINT_MAX_FILE_MB`) sont partagés avec le
module Drive ; `XIMI_BATCH_SIZE` pilote le parallélisme de ce module seul
(plafond 10 — au-delà, Graph throttle et le débit baisse).

## Limites assumées

- **Auteur des fichiers non préservé.** Les dates de création/modification le
  sont (`fileSystemInfo`), mais « Créé par / Modifié par » côté cible sera le
  compte d'application. L'usurpation d'auteur du module Drive n'a pas
  d'équivalent app-only en écriture SharePoint. Ximi manipule des URL et des
  fichiers, pas de l'attribution.
- **Historique des versions non repris** : seule la version courante est
  transférée. Les révisions suivantes s'empilent normalement côté cible.
- **Permissions internes au site non migrées** — le partage se fait au niveau du
  site, au groupe dynamique de l'agence, comme décidé.
- **Sens unique ONELA → Ouihelp.** Un fichier modifié côté Ouihelp est écrasé si
  la source bouge ensuite. Règle opérationnelle : **un seul côté à la fois**.
- Une suppression côté source envoie l'item **à la corbeille** du site cible
  (récupérable 93 jours), jamais une suppression définitive.

## Droits des dossiers « Clients » / « Intervenants »

Chaque site Ximi porte, dans sa bibliothèque « Documents », deux dossiers aux
destinataires différents : les RH voient les intervenants, le marketing et la
finance voient les clients. Le module reproduit ce découpage.

### Source des droits

Le plan est figé dans `ximiPermissionPlan.ts`, depuis l'export DSI
« Permissionsgroupsandusers » du 29/10/2026 : 73 sites × 2 dossiers, 81
principaux distincts.

Il n'est **pas** relu sur le tenant ONELA à l'exécution. Ce n'est pas un
raccourci : les groupes ONELA portent des `objectId` propres à ce tenant, qui
n'existent pas côté Ouihelp. Une copie d'ACL devrait de toute façon re-résoudre
chaque principal **par son nom** sur le tenant cible. Le plan figé n'ajoute donc
aucune imprécision, évite une permission Graph de lecture des ACL sur ONELA, et
a l'avantage décisif d'être relu par un humain et auditable en revue de code.

Deux coquilles de l'export (`SG-DYN-ONELA-QUALITE`, `SG-DYN-ONELA-FORMATION`,
une occurrence chacune sur 73) sont corrigées explicitement par
`SOURCE_GROUP_ALIASES`.

### Traduction des principaux

| Source (ONELA)                 | Cible (Ouihelp)                 |
| ------------------------------ | ------------------------------- |
| `SG-DYN-ONELA-AG-ARG`          | `ONELA - SG-DYN-AG-ARG`         |
| `SG-DYN-ONELA-RH-PAIE`         | `ONELA - SG-DYN-RH-PAIE`        |
| `cmarmouze@onela.com`          | `cathy.marmouze@mig.onela.com`  |

Les groupes suivent la convention déjà utilisée au niveau du site (« ONELA » passe
du milieu au préfixe) ; le préfixe est réglable par `XIMI_GROUP_TARGET_PREFIX`.

Les comptes passent d'abord par `ONELA_TO_OUIHELP_UPN` (la source est en
`<initiale><nom>`, la cible en `<prénom>.<nom>` : l'initiale ne permet pas de
remonter au prénom). À défaut, une recherche par nom de famille sur
`XIMI_USER_TARGET_DOMAIN` est tentée, et n'est retenue que si la correspondance
est **unique**. Deux homonymes ⇒ échec explicite, jamais un choix au hasard.

### Application

`applyFolderAcl` casse l'héritage des droits du dossier **sans recopier** les
attributions héritées : les recopier aurait laissé le groupe « Membres » du site
— donc toute l'agence — sur les deux dossiers, ce qui annulerait la séparation
voulue. Le groupe « Propriétaires » est en revanche réinjecté en contrôle total,
sans quoi les administrateurs du site perdraient la main sur un dossier de leur
propre site.

Les niveaux d'autorisation sont cherchés par `RoleTypeKind` et non par nom :
les sites sont créés en LCID 1036, où « Contribute » s'appelle « Contribuer ».
Réglable par `XIMI_FOLDER_ROLE_TYPE` (défaut 3 = Contribuer).

L'étape s'exécute **avant** la passe de transfert, et crée les deux dossiers au
besoin : les poser après aurait laissé une fenêtre pendant laquelle des documents
nominatifs arrivent dans un dossier encore ouvert à tous les membres du site.

Elle est non bloquante. Un échec ne laisse rien d'exposé — il prive d'accès les
groupes transverses pendant que l'agence, membre du site, garde le sien. C'est un
manque de droits, pas une fuite, et cela ne justifie pas d'arrêter un transfert de
plusieurs dizaines de Go. Reprise seule par
`POST /sharepoint-ximi/:id/retry-folder-permissions`.

### Prérequis supplémentaires

- app Ouihelp : `Sites.FullControl.All` (SharePoint, par certificat) — déjà
  requise pour la création des sites ;
- app Ouihelp : `User.Read.All` (Graph) pour résoudre les comptes du plan ;
- les groupes `ONELA - SG-DYN-*` doivent exister sur le tenant Ouihelp. Ceux qui
  manquent ressortent en échec nommé, dossier par dossier, sur la carte.

### Ce que l'étape ne fait pas

- aucun droit n'est posé sous les deux dossiers : les sous-dossiers héritent ;
- les droits de la source ne sont pas *comparés* à ceux de la cible — une
  modification faite à la main côté ONELA après l'export n'est pas détectée. Le
  plan est la référence ; il faut le régénérer pour la refléter.
