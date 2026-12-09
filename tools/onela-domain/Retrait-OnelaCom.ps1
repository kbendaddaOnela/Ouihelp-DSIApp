<#
.SYNOPSIS
  Retrait du domaine onela.com du tenant ONELA (decembre 2026), en 4 etapes.

.DESCRIPTION
  Inventaire  (par defaut) : tout ce qui bloque le retrait du domaine. Lecture seule.
  Renommer                 : passe chaque objet en <partie locale>@onelaservices.onmicrosoft.com
                             et retire ses adresses @onela.com. SIMULATION sans -Applique.
  Verifier                 : le domaine n'est-il plus reference nulle part ?
  Retirer                  : supprime onela.com du tenant (avec -Applique uniquement).

  La partie locale est CONSERVEE (jdupont@onela.com -> jdupont@onelaservices.onmicrosoft.com).
  La DSI App s'appuie dessus pour retrouver le compte Ouihelp d'un profil PC bascule apres le
  renommage (apps/api/src/modules/device-migration/onelaUpn.ts) : ne pas changer cette regle.

  Les MailUsers de routage des nouveaux arrivants (ExternalEmailAddress en @mig.onela.com) sont
  SUPPRIMES, pas renommes : apres la bascule du MX, leur alias Google recoit directement.

  A lancer APRES la bascule du MX sur Google : une fois les adresses retirees, Exchange ONELA
  ne livre plus rien pour onela.com.

  Chaque modification est ecrite dans un journal CSV (avant / apres) : c'est la trace pour un
  retour arriere manuel. Il n'y a pas de retour arriere automatique.

.PREREQUIS
  Install-Module Microsoft.Graph -Scope CurrentUser
  Install-Module ExchangeOnlineManagement -Scope CurrentUser
  Compte administrateur global du tenant ONELA.
  Synchro Entra Connect DESACTIVEE et conversion terminee (OnPremisesSyncEnabled = false) :
  un objet synchronise ne peut pas etre renomme dans le cloud.

.EXAMPLE
  .\Retrait-OnelaCom.ps1                              # inventaire
  .\Retrait-OnelaCom.ps1 -Etape Renommer              # simulation : ce qui serait fait
  .\Retrait-OnelaCom.ps1 -Etape Renommer -Applique    # execution
  .\Retrait-OnelaCom.ps1 -Etape Verifier
  .\Retrait-OnelaCom.ps1 -Etape Retirer -Applique
#>
[CmdletBinding()]
param(
  [ValidateSet('Inventaire', 'Renommer', 'Verifier', 'Retirer')]
  [string]$Etape = 'Inventaire',
  [switch]$Applique,
  [string]$Domaine = 'onela.com',
  [string]$DomaineInitial = 'onelaservices.onmicrosoft.com',
  # Domaine des comptes Google cibles : un MailUser qui y renvoie est un routage de nouvel arrivant
  [string]$DomaineRoutage = 'mig.onela.com',
  [string]$Sortie = (Join-Path $PWD ("retrait-onela-com-" + (Get-Date -Format 'yyyyMMdd-HHmm')))
)

$ErrorActionPreference = 'Stop'
$Domaine = $Domaine.ToLowerInvariant()
$DomaineInitial = $DomaineInitial.ToLowerInvariant()
New-Item -ItemType Directory -Force -Path $Sortie | Out-Null
$Journal = Join-Path $Sortie 'journal.csv'

function Write-Step([string]$Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "   OK  $Text" -ForegroundColor Green }
function Write-Warn([string]$Text) { Write-Host "   !!  $Text" -ForegroundColor Yellow }

function Test-OnDomain([string]$Address) {
  if (-not $Address) { return $false }
  $at = $Address.LastIndexOf('@')
  return ($at -gt 0) -and ($Address.Substring($at + 1).ToLowerInvariant() -eq $Domaine)
}

function Get-NewAddress([string]$Address) {
  $local = $Address.Substring(0, $Address.LastIndexOf('@')).ToLowerInvariant()
  return "$local@$DomaineInitial"
}

function Add-Journal([string]$Objet, [string]$Type, [string]$Action, [string]$Avant, [string]$Apres, [string]$Resultat) {
  [pscustomobject]@{
    Date     = (Get-Date).ToString('s')
    Mode     = $(if ($Applique) { 'execution' } else { 'simulation' })
    Objet    = $Objet
    Type     = $Type
    Action   = $Action
    Avant    = $Avant
    Apres    = $Apres
    Resultat = $Resultat
  } | Export-Csv -Path $Journal -Append -NoTypeInformation -Encoding UTF8 -Delimiter ';'
}

# Execute l'action, ou la decrit seulement en simulation. Une erreur est journalisee, pas fatale :
# un objet en echec ne doit pas empecher de traiter les autres.
function Invoke-Change([string]$Objet, [string]$Type, [string]$Action, [string]$Avant, [string]$Apres, [scriptblock]$Do) {
  if (-not $Applique) {
    Write-Host "   [simulation] $Type $Objet : $Action ($Avant -> $Apres)"
    Add-Journal $Objet $Type $Action $Avant $Apres 'simulation'
    return
  }
  try {
    & $Do
    Write-Ok "$Type $Objet : $Action"
    Add-Journal $Objet $Type $Action $Avant $Apres 'ok'
  } catch {
    Write-Warn "$Type $Objet : $Action ECHEC : $($_.Exception.Message)"
    Add-Journal $Objet $Type $Action $Avant $Apres "echec : $($_.Exception.Message)"
  }
}

function Connect-Tenant {
  if (-not (Get-MgContext)) {
    $scopes = @('Directory.Read.All', 'Domain.Read.All', 'Organization.Read.All', 'Application.Read.All')
    if ($Etape -in 'Renommer', 'Retirer') { $scopes += @('User.ReadWrite.All', 'Domain.ReadWrite.All') }
    Connect-MgGraph -Scopes $scopes -NoWelcome
  }
  $org = Get-MgOrganization
  $initial = ($org.VerifiedDomains | Where-Object { $_.IsInitial }).Name
  Write-Host "Tenant : $($org.DisplayName) ($initial)"
  if ($initial -and $initial.ToLowerInvariant() -ne $DomaineInitial) {
    throw "Le domaine initial du tenant est $initial, pas $DomaineInitial : mauvais tenant ou parametre -DomaineInitial a corriger."
  }
  try { Get-EXOMailbox -ResultSize 1 -ErrorAction Stop | Out-Null }
  catch { Connect-ExchangeOnline -ShowBanner:$false }
  return $org
}

# Destinataires Exchange qui portent au moins une adresse @onela.com.
# Get-Recipient et non Get-EXORecipient : ce dernier ne sait pas renvoyer IsDirSynced.
function Get-DomainRecipients {
  Get-Recipient -ResultSize Unlimited |
    Where-Object { $_.EmailAddresses | Where-Object { $_ -match '^smtp:' -and (Test-OnDomain ($_ -replace '^smtp:', '')) } }
}

function Get-DomainAddresses($Recipient) {
  @($Recipient.EmailAddresses | Where-Object { $_ -match '^smtp:' -and (Test-OnDomain ($_ -replace '^smtp:', '')) })
}

# ---------------------------------------------------------------------------------------------
function Invoke-Inventaire {
  $org = Connect-Tenant

  Write-Step 'Synchro Entra Connect'
  if ($org.OnPremisesSyncEnabled) {
    Write-Warn "Synchro ACTIVE (derniere synchro : $($org.OnPremisesLastSyncDateTime)). La desactiver et attendre la fin de la conversion avant l'etape Renommer."
  } else { Write-Ok 'Synchro desactivee (ou jamais activee)' }

  Write-Step "Domaine $Domaine et sous-domaines dans ce tenant"
  $domains = Get-MgDomain -All
  $root = $domains | Where-Object { $_.Id -eq $Domaine }
  if (-not $root) { Write-Ok "$Domaine n'est plus dans ce tenant" ; return }
  Write-Host "   $Domaine : authentification $($root.AuthenticationType), par defaut : $($root.IsDefault)"
  if ($root.IsDefault) { Write-Warn "$Domaine est le domaine PAR DEFAUT : choisir $DomaineInitial comme domaine par defaut avant le retrait." }
  if ($root.AuthenticationType -eq 'Federated') { Write-Warn "$Domaine est FEDERE : le repasser en Managed avant tout." }
  $subs = @($domains | Where-Object { $_.Id -like "*.$Domaine" })
  foreach ($s in $subs) { Write-Warn "Sous-domaine $($s.Id) present : a retirer de ce tenant AVANT $Domaine" }
  if (-not $subs) { Write-Ok 'Aucun sous-domaine' }

  Write-Step 'Objets Entra qui referencent le domaine (Get-MgDomainNameReference)'
  $refs = @(Get-MgDomainNameReference -DomainId $Domaine -All)
  $refRows = foreach ($r in $refs) {
    [pscustomobject]@{
      Type = ($r.AdditionalProperties['@odata.type'] -replace '#microsoft.graph.', '')
      Nom  = $r.AdditionalProperties['displayName']
      UPN  = $r.AdditionalProperties['userPrincipalName']
      Mail = $r.AdditionalProperties['mail']
      Synchronise = $r.AdditionalProperties['onPremisesSyncEnabled']
      Id   = $r.Id
    }
  }
  $refRows | Export-Csv (Join-Path $Sortie 'references-entra.csv') -NoTypeInformation -Encoding UTF8 -Delimiter ';'
  $refRows | Group-Object Type | ForEach-Object { Write-Host ("   {0,-28} {1}" -f $_.Name, $_.Count) }
  $synced = @($refRows | Where-Object { $_.Synchronise })
  if ($synced) { Write-Warn "$($synced.Count) objet(s) synchronise(s) depuis l'AD : non renommables dans le cloud tant que la synchro tourne" }

  Write-Step 'Destinataires Exchange avec une adresse @onela.com'
  $recipients = @(Get-DomainRecipients)
  $rows = foreach ($r in $recipients) {
    $isRouting = ($r.RecipientTypeDetails -eq 'MailUser') -and ("$($r.ExternalEmailAddress)" -match "@$([regex]::Escape($DomaineRoutage))$")
    [pscustomobject]@{
      Type      = $r.RecipientTypeDetails
      Nom       = $r.DisplayName
      Principale = $r.PrimarySmtpAddress
      AdressesOnelaCom = (Get-DomainAddresses $r | ForEach-Object { $_ -replace '^smtp:', '' }) -join ' '
      ActionPrevue = $(if ($isRouting) { 'supprimer (routage nouvel arrivant)' } else { 'renommer' })
      Synchronise = $r.IsDirSynced
      Identite  = $r.Identity
    }
  }
  $rows | Export-Csv (Join-Path $Sortie 'destinataires-exchange.csv') -NoTypeInformation -Encoding UTF8 -Delimiter ';'
  $rows | Group-Object Type | ForEach-Object { Write-Host ("   {0,-34} {1}" -f $_.Name, $_.Count) }

  Write-Step 'Conflits : la nouvelle adresse existe-t-elle deja ?'
  $conflicts = 0
  foreach ($r in $recipients) {
    if (-not (Test-OnDomain $r.PrimarySmtpAddress)) { continue }
    $new = Get-NewAddress $r.PrimarySmtpAddress
    $other = Get-EXORecipient -Identity $new -ErrorAction SilentlyContinue
    if ($other -and $other.Guid -ne $r.Guid) {
      Write-Warn "$($r.PrimarySmtpAddress) -> $new deja porte par $($other.DisplayName)"
      $conflicts++
    }
  }
  if (-not $conflicts) { Write-Ok 'Aucun conflit' }

  Write-Step 'Applications avec un URI d''identifiant sur le domaine (a corriger a la main)'
  $apps = @(Get-MgApplication -All -Property DisplayName, AppId, IdentifierUris |
      Where-Object { $_.IdentifierUris -match [regex]::Escape($Domaine) })
  foreach ($a in $apps) { Write-Warn "$($a.DisplayName) ($($a.AppId)) : $($a.IdentifierUris -join ', ')" }
  if (-not $apps) { Write-Ok 'Aucune' }

  Write-Host ''
  Write-Host "Fichiers ecrits dans $Sortie" -ForegroundColor Cyan
}

# ---------------------------------------------------------------------------------------------
function Invoke-Renommer {
  $org = Connect-Tenant
  # En simulation, la synchro active n'empeche pas l'apercu : les objets encore synchronises sont
  # montres tels qu'ils seront traites apres la conversion. En execution, elle reste bloquante.
  if ($org.OnPremisesSyncEnabled -and $Applique) { throw 'Synchro Entra Connect encore active : la desactiver (et attendre la conversion) avant de renommer.' }
  if (-not $Applique) { Write-Warn 'SIMULATION : rien ne sera modifie. Ajouter -Applique pour executer.' }
  if ($org.OnPremisesSyncEnabled) { Write-Warn 'Synchro encore active : apercu de ce qui sera fait une fois les objets convertis en comptes cloud.' }

  # UPN EN PREMIER : Exchange refuse de retirer d'une boite l'adresse qui est aussi son
  # identifiant de connexion (WindowsLiveID = UPN).
  Write-Step '1/3 UPN des comptes Entra'
  $users = @(Get-MgUser -All -Property Id, DisplayName, UserPrincipalName, Mail, OnPremisesSyncEnabled |
      Where-Object { Test-OnDomain $_.UserPrincipalName })
  foreach ($u in $users) {
    $new = Get-NewAddress $u.UserPrincipalName
    $name = "$($u.DisplayName) <$($u.UserPrincipalName)>"
    if ($u.OnPremisesSyncEnabled -and $Applique) { Add-Journal $name 'User' 'ignore' $u.UserPrincipalName '' 'compte synchronise'; Write-Warn "$name synchronise : ignore"; continue }
    $taken = Get-MgUser -Filter "userPrincipalName eq '$new'" -ErrorAction SilentlyContinue
    if ($taken -and $taken.Id -ne $u.Id) { Add-Journal $name 'User' 'conflit' $u.UserPrincipalName $new "deja pris par $($taken.DisplayName)"; Write-Warn "$name : $new deja pris"; continue }
    Invoke-Change $name 'User' 'UPN' $u.UserPrincipalName $new { Update-MgUser -UserId $u.Id -UserPrincipalName $new }
  }

  if ($Applique -and $users) {
    Write-Host 'Attente de 2 min : replication du nouvel UPN vers Exchange' -ForegroundColor Cyan
    Start-Sleep -Seconds 120
  }

  Write-Step '2/3 Destinataires Exchange'
  foreach ($r in @(Get-DomainRecipients)) {
    $id = $r.Guid.ToString()
    $name = "$($r.DisplayName) <$($r.PrimarySmtpAddress)>"
    $type = "$($r.RecipientTypeDetails)"
    $remove = Get-DomainAddresses $r
    $oldPrimary = "$($r.PrimarySmtpAddress)"
    $newPrimary = $(if (Test-OnDomain $oldPrimary) { Get-NewAddress $oldPrimary } else { $oldPrimary })
    # Adresses a retirer, au format secondaire. Une principale ne peut pas etre retiree : quand la
    # principale change, l'ancienne devient secondaire et part avec les autres (le retrait est
    # lance APRES le changement de principale) ; sinon on ne retire que les secondaires.
    $allDomain = @($remove | ForEach-Object { 'smtp:' + ($_ -replace '^smtp:', '') })
    $secondaries = @($allDomain | Where-Object { ($_ -replace '^smtp:', '') -ne $oldPrimary.ToLowerInvariant() -and ($_ -replace '^smtp:', '') -ne $oldPrimary })
    $toRemove = $(if ($newPrimary -ne $oldPrimary) { $allDomain } else { $secondaries })

    if ($r.IsDirSynced -and $Applique) { Add-Journal $name $type 'ignore' $oldPrimary '' 'objet synchronise depuis l''AD'; Write-Warn "$name synchronise : ignore"; continue }

    switch ($type) {
      'MailUser' {
        if ("$($r.ExternalEmailAddress)" -match "@$([regex]::Escape($DomaineRoutage))$") {
          Invoke-Change $name $type 'suppression du MailUser de routage' $oldPrimary "$($r.ExternalEmailAddress)" { Remove-MailUser -Identity $id -Confirm:$false }
        } else {
          Invoke-Change $name $type 'adresse principale' $oldPrimary $newPrimary { Set-MailUser -Identity $id -PrimarySmtpAddress $newPrimary }
          if ($toRemove) { Invoke-Change $name $type 'retrait des adresses' ($toRemove -join ' ') '' { Set-MailUser -Identity $id -EmailAddresses @{ Remove = $toRemove } } }
        }
      }
      { $_ -in 'UserMailbox', 'SharedMailbox', 'RoomMailbox', 'EquipmentMailbox', 'SchedulingMailbox' } {
        if ($newPrimary -ne $oldPrimary) { Invoke-Change $name $type 'adresse principale' $oldPrimary $newPrimary { Set-Mailbox -Identity $id -WindowsEmailAddress $newPrimary } }
        if ($toRemove) { Invoke-Change $name $type 'retrait des adresses' ($toRemove -join ' ') '' { Set-Mailbox -Identity $id -EmailAddresses @{ Remove = $toRemove } } }
      }
      { $_ -in 'MailUniversalDistributionGroup', 'MailUniversalSecurityGroup', 'MailNonUniversalGroup', 'RoomList' } {
        if ($newPrimary -ne $oldPrimary) { Invoke-Change $name $type 'adresse principale' $oldPrimary $newPrimary { Set-DistributionGroup -Identity $id -PrimarySmtpAddress $newPrimary -BypassSecurityGroupManagerCheck } }
        if ($toRemove) { Invoke-Change $name $type 'retrait des adresses' ($toRemove -join ' ') '' { Set-DistributionGroup -Identity $id -EmailAddresses @{ Remove = $toRemove } -BypassSecurityGroupManagerCheck } }
      }
      'DynamicDistributionGroup' {
        if ($newPrimary -ne $oldPrimary) { Invoke-Change $name $type 'adresse principale' $oldPrimary $newPrimary { Set-DynamicDistributionGroup -Identity $id -PrimarySmtpAddress $newPrimary } }
        if ($toRemove) { Invoke-Change $name $type 'retrait des adresses' ($toRemove -join ' ') '' { Set-DynamicDistributionGroup -Identity $id -EmailAddresses @{ Remove = $toRemove } } }
      }
      'GroupMailbox' {
        if ($newPrimary -ne $oldPrimary) { Invoke-Change $name $type 'adresse principale' $oldPrimary $newPrimary { Set-UnifiedGroup -Identity $id -PrimarySmtpAddress $newPrimary } }
        if ($toRemove) { Invoke-Change $name $type 'retrait des adresses' ($toRemove -join ' ') '' { Set-UnifiedGroup -Identity $id -EmailAddresses @{ Remove = $toRemove } } }
      }
      'MailContact' {
        if ($secondaries) { Invoke-Change $name $type 'retrait des adresses' ($secondaries -join ' ') '' { Set-MailContact -Identity $id -EmailAddresses @{ Remove = $secondaries } } }
        if (Test-OnDomain $oldPrimary) { Add-Journal $name $type 'a traiter a la main' $oldPrimary '' 'contact dont l''adresse principale est sur le domaine'; Write-Warn "$name : contact a traiter a la main" }
      }
      default {
        Add-Journal $name $type 'a traiter a la main' $oldPrimary '' 'type non pris en charge par le script'
        Write-Warn "$name : type $type non pris en charge, a traiter a la main"
      }
    }
  }

  Write-Step '3/3 Applications'
  $apps = @(Get-MgApplication -All -Property DisplayName, AppId, IdentifierUris | Where-Object { $_.IdentifierUris -match [regex]::Escape($Domaine) })
  foreach ($a in $apps) { Add-Journal $a.DisplayName 'Application' 'a traiter a la main' ($a.IdentifierUris -join ' ') '' 'URI d''identifiant'; Write-Warn "$($a.DisplayName) : URI d'identifiant a modifier a la main" }

  Write-Host ''
  Write-Host "Journal : $Journal" -ForegroundColor Cyan
  if ($Applique) { Write-Host 'Attendre 15 a 30 min (replication Exchange -> Entra), puis : -Etape Verifier' -ForegroundColor Cyan }
}

# ---------------------------------------------------------------------------------------------
function Invoke-Verifier {
  Connect-Tenant | Out-Null
  $left = 0
  $refs = @(Get-MgDomainNameReference -DomainId $Domaine -All -ErrorAction SilentlyContinue)
  foreach ($r in $refs) {
    Write-Warn ("{0} {1} {2}" -f ($r.AdditionalProperties['@odata.type'] -replace '#microsoft.graph.', ''), $r.AdditionalProperties['displayName'], $r.AdditionalProperties['userPrincipalName'])
    $left++
  }
  foreach ($r in @(Get-DomainRecipients)) { Write-Warn "Exchange $($r.RecipientTypeDetails) $($r.DisplayName) <$($r.PrimarySmtpAddress)>"; $left++ }
  foreach ($s in @(Get-MgDomain -All | Where-Object { $_.Id -like "*.$Domaine" })) { Write-Warn "Sous-domaine $($s.Id)"; $left++ }
  if ($left) {
    Write-Host ''
    Write-Host "$left reference(s) restante(s) : le retrait sera refuse." -ForegroundColor Red
    Write-Host 'Les adresses SIP (Teams) et les references residuelles se nettoient souvent toutes seules en 30 min ; sinon les traiter a la main.'
  } else {
    Write-Ok "Plus aucune reference : pret pour -Etape Retirer -Applique"
  }
}

function Invoke-Retirer {
  Connect-Tenant | Out-Null
  if (-not $Applique) { Write-Warn "SIMULATION : Remove-MgDomain -DomainId $Domaine serait lance. Ajouter -Applique."; return }
  Remove-MgDomain -DomainId $Domaine
  Add-Journal $Domaine 'Domaine' 'retrait' $Domaine '' 'demande envoyee'
  Write-Ok "Retrait de $Domaine demande. Suivre dans le centre d'administration Microsoft 365 > Domaines (quelques minutes)."
  Write-Host "Ensuite : verifier $Domaine dans Entra Ouihelp (nouvel enregistrement TXT MS=...)." -ForegroundColor Cyan
}

switch ($Etape) {
  'Inventaire' { Invoke-Inventaire }
  'Renommer'   { Invoke-Renommer }
  'Verifier'   { Invoke-Verifier }
  'Retirer'    { Invoke-Retirer }
}
