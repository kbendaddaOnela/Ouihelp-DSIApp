# Bascule du domaine onela.com : ONELA → Ouihelp / Google

> Plan d'exécution, mis à jour le 02/12/2026. **Échéance : 15/12/2026.**
> Version à présenter : la page « Bascule onela.com » (lien donné avec ce document).

## Le contexte en 4 lignes

- Toutes les migrations sont **terminées** : mail, agendas, contacts, BAL partagées, SharePoint, sites d'agence. Il n'y a plus ni delta ni synchro.
- Le tenant ONELA **est conservé** : licences ramenées à 1 au 31/12, abonnement Azure gardé. L'AD n'a pas d'obligation d'arrêt au 31/12.
- Pas d'Exchange Online chez Ouihelp : le domaine s'y ajoute sans effet de bord sur la messagerie.
- Il reste à **déplacer le domaine** : le mail d'`onela.com` arrive chez Google, et le domaine quitte ONELA pour être vérifié chez Ouihelp.

## Ce qui change, ce qui ne change pas

| | Avant | Après le 14/12 |
|---|---|---|
| Mail entrant `@onela.com` | Exchange ONELA, puis redirection vers Google | **Directement chez Google** (MX) |
| Comptes Google des utilisateurs | `prenom.nom@mig.onela.com` + alias `@onela.com` | **Inchangés** |
| Connexion Google (SSO Entra Ouihelp) | `@mig.onela.com` | **Inchangée** |
| Comptes du tenant ONELA | `xxx@onela.com` | `xxx@onelaservices.onmicrosoft.com` (même partie locale) |
| Domaine `onela.com` | vérifié dans ONELA | **vérifié dans Ouihelp** |
| Création d'un nouvel arrivant | MailUser ONELA + compte Google | **Compte Google seul** (étape 3 sautée) |

## Les 3 étapes

```
 Préparer (02 → 09/12)  ──►  Basculer le MX (jeu. 10/12, 18 h)  ──►  Déplacer le domaine (lun. 14/12)  ──►  Marge (15/12)
 rien de visible             réversible                               irréversible
```

### Étape 1 : préparer (du 02 au 09/12)

| # | Action | Qui / outil | Fait |
|---|---|---|---|
| 1.1 | **Désactiver la synchro Entra Connect** (lancée le 02/12, conversion jusqu'à 72 h) | Khalid | ☐ |
| 1.2 | Déployer la DSI App (contrôle de couverture, interrupteur nouvel arrivant, correction des profils PC). Sans risque : aucun import ne tourne. | DSI App | ☐ |
| 1.3 | **Contrôle de couverture** : module « Bascule onela.com » → Lancer le contrôle. Objectif : **0 adresse manquante**. | DSI App | ☐ |
| 1.4 | Pour chaque adresse manquante : alias sur le bon compte Google, ou groupe Google (listes de distribution), ou décision « abandonnée ». | Console Google | ☐ |
| 1.5 | **Inventaire ONELA** : module « Bascule onela.com » → Lancer l'inventaire (lecture seule), puis une **simulation** à relire (export CSV). Retirer le sous-domaine `test-mig.onela.com` s'il ne sert plus. | DSI App | ☐ |
| 1.6 | **DKIM Google** pour `onela.com` : générer la clé, publier `google._domainkey`, démarrer l'authentification. | Console Google + DNS | ☐ |
| 1.7 | Boîte « destinataires inconnus » : Gmail → Routage → les adresses inconnues vont vers une boîte DSI pendant 30 jours au lieu d'être rejetées. | Console Google | ☐ |
| 1.8 | Applications et photocopieurs qui envoient par `smtp.office365.com` → relais SMTP Google. Identifier les plages `194.50.29.0/24` et `185.29.180.0/24` du SPF. | DSI | ☐ |
| 1.9 | Vérifier l'accès au DNS d'`onela.com` (bureau d'enregistrement) et noter les valeurs actuelles. | DSI | ☐ |
| 1.10 | Mardi 08/12 : **TTL du MX à 300 s**. | DNS | ☐ |
| 1.11 | Lundi 07/12 : message aux utilisateurs (« n'utilisez plus Outlook ni Teams ONELA à partir du 10/12 au soir ») et aux expéditeurs en masse (Xelya, Brevo, Ximi). | DSI | ☐ |
| 1.12 | PC joints seulement à Entra ONELA : basculer en priorité ceux qui peuvent l'être avant le 14/12 (voir « PC »). | DSI App | ☐ |

**Go / no-go : mercredi 09/12 à 16 h.** Conditions : contrôle de couverture à 0 manquante, DKIM actif, TTL à 300 s depuis plus de 24 h, synchro désactivée (ou conversion en cours), accès DNS testé.

### Étape 2 : basculer le MX (jeudi 10/12, 18 h)

| Heure | Action | Contrôle |
|---|---|---|
| 18 h 00 | MX `onela.com` → **`smtp.google.com`, priorité 1** ; supprimer `onela-com.mail.protection.outlook.com`. | `dig MX onela.com` sur deux résolveurs publics |
| 18 h 15 | Envois de test depuis une boîte externe : ancienne adresse (`pnom@`), nouveau format (`prenom.nom@`), une BAL partagée, une liste, un nouvel arrivant, une adresse inconnue. | Tout arrive dans Gmail ; l'inconnue arrive dans la boîte DSI |
| 18 h 30 | App Service : `ONELA_ROUTING_ENABLED=false` (redémarre le conteneur). | Création d'un compte de test : étape 3 « sautée » |
| ven. 11/12 | Suivi des messages Exchange ONELA : l'entrant externe tombe à zéro en quelques heures. | Trace de messages |
| ven. 11/12 → lun. 14/12 | Dépouiller la boîte DSI deux fois par jour : chaque adresse trouvée devient un alias ou un groupe. | |

**Retour arrière possible jusqu'au lundi** : remettre le MX Exchange. Les redirections Exchange → Google sont encore en place, rien n'est perdu.

### Étape 3 : déplacer le domaine (lundi 14/12)

| # | Action | Outil |
|---|---|---|
| 3.1 | Inventaire : synchro « coupée » (`OnPremisesSyncEnabled = false`), plus de sous-domaine. | DSI App |
| 3.2 | Nouvelle simulation, à relire (filtres « Erreur », « À la main », export CSV). | DSI App |
| 3.3 | **Exécution** (admin, taper `onela.com` pour confirmer). Ordre : UPN des comptes, 2 min de réplication, Exchange (nouvelle adresse principale, toutes les adresses `@onela.com` retirées, MailUsers de routage supprimés), purge de la corbeille Entra. Suivi en direct, journal par objet. | DSI App |
| 3.4 | Corriger à la main ce qui est signalé « À la main » : applications (URI d'identifiant), contacts, conflits. Relancer l'exécution pour reprendre les erreurs : elle ne refait que ce qui reste. | DSI App + centre d'admin |
| 3.5 | 30 min plus tard : relancer l'inventaire → « Plus rien ne bloque ». | DSI App |
| 3.6 | « Retirer onela.com » (admin, confirmation tapée). Le serveur refait la vérification avant d'appeler Microsoft. | DSI App |
| 3.7 | **Entra Ouihelp** : ajouter `onela.com`, publier le TXT `MS=…`, vérifier. `mig.onela.com` devient son sous-domaine. | Entra Ouihelp + DNS |
| 3.8 | **DNS** : supprimer l'ancien `MS=` d'ONELA, `autodiscover`, `selector1/2._domainkey` ; retirer `include:spf.protection.outlook.com` du SPF. Garder `enterpriseregistration` et `enterpriseenrollment`. | DNS |
| 3.9 | Tests de réception (comme à 18 h 15 le 10/12) et un envoi depuis Gmail vers une boîte externe (en-têtes : SPF, DKIM et DMARC à « pass »). | |

**Point de non-retour : 3.3.** Le journal de chaque exécution (en base, exportable en CSV) garde l'avant / après de chaque objet. En secours, le script `tools/onela-domain/Retrait-OnelaCom.ps1` fait la même chose depuis PowerShell.

**Mardi 15/12 : marge.**

## PC

| Type de PC | Impact du renommage des comptes ONELA | À faire |
|---|---|---|
| **Hybrides** (AD + Entra ONELA) | **Aucun** sur l'ouverture de session : elle passe par l'AD, que le renommage ne touche pas (la synchro étant coupée). | Rien. La bascule vers Ouihelp continue normalement. |
| **Entra Joined seuls** (Intune ONELA) | La session s'ouvre toujours et le profil est conservé (le SID ne change pas). Mais l'utilisateur doit taper **son nouvel identifiant** `…@onelaservices.onmicrosoft.com`. Le code PIN Windows Hello continue souvent de marcher, sans garantie. | **Basculer en priorité avant le 14/12.** Après, la bascule reste possible : la DSI App retrouve le compte Ouihelp sous l'ancienne adresse (correction livrée). |

À ne pas oublier :

- **Désactiver la synchro (votre question)** : pas d'impact sur l'ouverture de session des hybrides (Kerberos AD). Pour les Entra Joined, c'est vrai **si l'authentification ONELA est en synchronisation du hachage de mot de passe** : les mots de passe restent dans le cloud. En authentification directe (agent PTA) ou fédérée (ADFS), les comptes convertis n'auraient plus de mot de passe cloud valable. → Vérifier « Authentification utilisateur » dans Entra Connect avant de couper. Après la coupure, un changement de mot de passe dans l'AD ne remonte plus dans Entra ONELA.
- Publier le script de plateforme de l'agent **dans Intune Ouihelp** : c'est le seul moyen de le mettre à jour sur les PC déjà basculés.
- Clés BitLocker : elles restent lisibles dans Entra ONELA (tenant conservé). Un export de précaution reste recommandé, et les clés présentes dans l'AD seulement (« 0 clé » dans Entra) sont à exporter avant tout arrêt de l'AD.

## La DSI App

Livré sur la branche `feat/bascule-onela-com` :

1. **Module « Bascule onela.com »** (menu de la DSI App, `/api/domain-cutover`) : contrôle de couverture, inventaire / vérification, simulation, exécution du renommage avec journal par objet, retrait du domaine. Lecture : `migration:read` ; simulation : `migration:write` ; exécution et retrait : `domain-cutover:execute` (admins). Droits à ajouter à l'application ONELA : `User.ReadWrite.All` (UPN), `Domain.ReadWrite.All` (retrait du domaine), `Application.Read.All` (inventaire des applications) ; le rôle Entra « Administrateur de rôle privilégié » pour renommer les comptes admins ; un rôle Exchange qui permet de modifier boîtes, groupes et contacts.
   **Check-list** (en tête du module) : toutes les étapes de ce document, cochées pour toute l'équipe (qui, quand, note), avec des indications tirées du dernier inventaire. La définition des étapes est dans `packages/shared/src/domainCutoverChecklist.ts` : à tenir alignée avec ce document.
   **Contrôle de couverture** (dans le module). Il lit les adresses `@onela.com` des utilisateurs, BAL, groupes et contacts ONELA, adresses secondaires comprises, et cherche chacune chez Google (compte, alias ou groupe). Export CSV. Les groupes et les contacts demandent `Group.Read.All` et `OrgContact.Read.All` sur l'application ONELA : sans eux, le contrôle passe avec un avertissement.
2. **Interrupteur `ONELA_ROUTING_ENABLED`** (création de comptes) : à `false`, l'étape 3 « Routage ONELA » est sautée. Sinon, après le retrait du domaine, elle échouerait et bloquerait toute la finalisation Google des nouveaux arrivants. Un compte resté en erreur se débloque avec « Relancer le provisioning ».
3. **Correspondance des profils PC** après le renommage : `xxx@onelaservices.onmicrosoft.com` est aussi cherché comme `xxx@onela.com`.
4. **Script de secours** `tools/onela-domain/Retrait-OnelaCom.ps1` : Inventaire / Renommer (simulation par défaut) / Vérifier / Retirer, avec journal CSV. Même ordre que le module (UPN d'abord).

## Après le 15/12

- Couper la boîte « destinataires inconnus » mi-janvier.
- DMARC : `p=quarantine` après 4 à 6 semaines de rapports propres (`dsi@onela.com` doit exister chez Google pour les recevoir), puis `p=reject`.
- 31/12 : licences ONELA ramenées à 1. Les BAL sans licence sont supprimées au bout de 30 jours. Leur contenu est déjà chez Google, mais une boîte qui doit être conservée pour raison légale doit être mise en conservation **avant** le retrait de sa licence.
- Plus tard, si besoin : UPN et adresses Google principales en `@onela.com` (projet à part, avec un pilote).
