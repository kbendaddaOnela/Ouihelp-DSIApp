import 'dotenv/config'
import { migrate } from 'drizzle-orm/mysql2/migrator'
import { sql } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { ONELA_AGENCIES, AGENCY_MAILBOXES } from '@dsi-app/shared'
import { db, pool } from './index'
import path from 'path'

// Hotfix : applique les changements de schéma critiques manquants au cas où Drizzle
// les aurait marqués comme appliqués sans que le SQL soit réellement exécuté.
//
// Instantané du schéma : UNE requête INFORMATION_SCHEMA pour toutes les colonnes
// (et une pour les tables) au lieu d'une par patch (~120 à chaque démarrage, les
// workers n'étant lancés qu'après). Invalidé après chaque DDL appliqué, pour que
// les contrôles suivants voient les colonnes ajoutées dans le même passage.
interface ColumnInfo {
  nullable: boolean
  /** Type SQL complet, ex. "enum('pending','running')" */
  type: string
  charset: string | null
}
interface SchemaSnapshot {
  columns: Map<string, ColumnInfo>
  tables: Set<string>
}
let schemaSnapshot: SchemaSnapshot | null = null

async function getSchemaSnapshot(): Promise<SchemaSnapshot> {
  if (schemaSnapshot) return schemaSnapshot
  const [colRows] = (await pool.query(
    `SELECT TABLE_NAME, COLUMN_NAME, IS_NULLABLE, COLUMN_TYPE, CHARACTER_SET_NAME
       FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`,
  )) as [
    Array<{ TABLE_NAME: string; COLUMN_NAME: string; IS_NULLABLE: string; COLUMN_TYPE: string; CHARACTER_SET_NAME: string | null }>,
    unknown,
  ]
  const [tableRows] = (await pool.query(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
  )) as [Array<{ TABLE_NAME: string }>, unknown]
  const columns = new Map<string, ColumnInfo>()
  for (const r of colRows) {
    columns.set(`${r.TABLE_NAME}.${r.COLUMN_NAME}`, {
      nullable: r.IS_NULLABLE === 'YES',
      type: r.COLUMN_TYPE,
      charset: r.CHARACTER_SET_NAME,
    })
  }
  schemaSnapshot = { columns, tables: new Set(tableRows.map((r) => r.TABLE_NAME)) }
  return schemaSnapshot
}

/** Exécute un DDL et invalide l'instantané du schéma. */
async function runDdl(ddl: string): Promise<void> {
  try {
    await db.execute(sql.raw(ddl))
  } finally {
    schemaSnapshot = null
  }
}

async function columnInfo(table: string, column: string): Promise<ColumnInfo | undefined> {
  return (await getSchemaSnapshot()).columns.get(`${table}.${column}`)
}

async function columnExists(table: string, column: string): Promise<boolean> {
  return (await columnInfo(table, column)) !== undefined
}

async function columnIsNullable(table: string, column: string): Promise<boolean> {
  return (await columnInfo(table, column))?.nullable === true
}

/** Type SQL complet d'une colonne, ex. "enum('pending','running')". */
async function columnType(table: string, column: string): Promise<string | null> {
  return (await columnInfo(table, column))?.type ?? null
}

async function tableExists(table: string): Promise<boolean> {
  return (await getSchemaSnapshot()).tables.has(table)
}

async function ensureSchemaPatches() {
  // Colonnes à ajouter sur la table migrations
  const columnPatches: Array<{ table: string; column: string; ddl: string }> = [
    { table: 'migrations', column: 'step_google_alias', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`step_google_alias\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'migrations', column: 'google_alias_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`google_alias_error\` text` },
    { table: 'migrations', column: 'mail_total', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_total\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'mail_migrated', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_migrated\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'mail_failed', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_failed\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'mail_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_error\` text` },
    { table: 'migrations', column: 'mail_started_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_started_at\` timestamp NULL` },
    { table: 'migrations', column: 'mail_finished_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_finished_at\` timestamp NULL` },
    // Calendar
    { table: 'migrations', column: 'step_calendar_migration', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`step_calendar_migration\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'migrations', column: 'cal_total', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_total\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'cal_migrated', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_migrated\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'cal_failed', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_failed\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'cal_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_error\` text` },
    { table: 'migrations', column: 'cal_started_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_started_at\` timestamp NULL` },
    { table: 'migrations', column: 'cal_finished_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_finished_at\` timestamp NULL` },
    // Contacts
    { table: 'migrations', column: 'step_contacts_migration', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`step_contacts_migration\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'migrations', column: 'contacts_total', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_total\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'contacts_migrated', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_migrated\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'contacts_failed', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_failed\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'contacts_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_error\` text` },
    { table: 'migrations', column: 'contacts_started_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_started_at\` timestamp NULL` },
    { table: 'migrations', column: 'contacts_finished_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_finished_at\` timestamp NULL` },
    // Delta sync timestamps
    { table: 'migrations', column: 'mail_last_sync_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_last_sync_at\` timestamp NULL` },
    { table: 'migrations', column: 'cal_last_sync_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`cal_last_sync_at\` timestamp NULL` },
    { table: 'migrations', column: 'contacts_last_sync_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`contacts_last_sync_at\` timestamp NULL` },
    { table: 'migrations', column: 'archived', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`archived\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'archived_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`archived_at\` timestamp NULL` },
    { table: 'ximi_migrations', column: 'dynamic_groups', ddl: `ALTER TABLE \`ximi_migrations\` ADD COLUMN \`dynamic_groups\` text` },
    { table: 'ximi_migrations', column: 'folder_permissions', ddl: `ALTER TABLE \`ximi_migrations\` ADD COLUMN \`folder_permissions\` text` },
    { table: 'ximi_migrations', column: 'folder_permission_status', ddl: `ALTER TABLE \`ximi_migrations\` ADD COLUMN \`folder_permission_status\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'ximi_migrations', column: 'folder_permission_error', ddl: `ALTER TABLE \`ximi_migrations\` ADD COLUMN \`folder_permission_error\` text` },
    { table: 'sync_status', column: 'sync_step', ddl: `ALTER TABLE \`sync_status\` ADD COLUMN \`sync_step\` varchar(100)` },
    { table: 'budget_items', column: 'billing_entity', ddl: `ALTER TABLE \`budget_items\` ADD COLUMN \`billing_entity\` enum('BALM','NHS','NHS PACA','ONELA Services','ONELA SAS','Colisee Domicile')` },
    { table: 'budget_items', column: 'quantity', ddl: `ALTER TABLE \`budget_items\` ADD COLUMN \`quantity\` int NOT NULL DEFAULT 1` },
    { table: 'budget_items', column: 'unit_cost', ddl: `ALTER TABLE \`budget_items\` ADD COLUMN \`unit_cost\` decimal(12,2)` },
    { table: 'sync_status', column: 'sync_progress', ddl: `ALTER TABLE \`sync_status\` ADD COLUMN \`sync_progress\` int NOT NULL DEFAULT 0` },
    { table: 'migrations', column: 'step_ou_move', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`step_ou_move\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'migrations', column: 'ou_move_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`ou_move_error\` text` },
    // Sujet et date de réception pour les messages migrés (diagnostic erreurs)
    { table: 'migrated_messages', column: 'subject', ddl: `ALTER TABLE \`migrated_messages\` ADD COLUMN \`subject\` varchar(500)` },
    { table: 'migrated_messages', column: 'received_at', ddl: `ALTER TABLE \`migrated_messages\` ADD COLUMN \`received_at\` timestamp NULL` },
    // Shared mailbox : delta sync
    { table: 'shared_migrations', column: 'mail_last_sync_at', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`mail_last_sync_at\` timestamp NULL` },
    // Shared mailbox : routing address override pour dual delivery
    { table: 'shared_migrations', column: 'dual_delivery_bcc_address', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`dual_delivery_bcc_address\` varchar(320)` },
    // Migration users : suivi de l'activation du nouveau format prenom.nom@onela.com
    { table: 'migrations', column: 'step_new_format', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`step_new_format\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'migrations', column: 'new_format_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`new_format_error\` text` },
    // SharePoint : fichiers ignorés (trop volumineux) + migration des versions
    { table: 'sharepoint_migrations', column: 'skipped_items', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`skipped_items\` int NOT NULL DEFAULT 0` },
    { table: 'sharepoint_migrations', column: 'migrate_versions', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`migrate_versions\` boolean NOT NULL DEFAULT true` },
    { table: 'sharepoint_migrations', column: 'selected_roots', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`selected_roots\` text` },
    // SharePoint : mode analyse (dry run) + résultat de répartition par dossier
    { table: 'sharepoint_migrations', column: 'analyze_only', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`analyze_only\` boolean NOT NULL DEFAULT false` },
    { table: 'sharepoint_migrations', column: 'analysis_result', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`analysis_result\` text` },
    { table: 'sharepoint_migrations', column: 'max_versions', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`max_versions\` int NOT NULL DEFAULT 5` },
    // SharePoint : octets soldés (migrés + ignorés + en erreur) pour la barre en Go
    { table: 'sharepoint_migrations', column: 'processed_bytes', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`processed_bytes\` bigint NOT NULL DEFAULT 0` },
    // SharePoint : synchro delta — date de modif SharePoint au moment du transfert
    { table: 'sharepoint_migrated_items', column: 'sp_last_modified', ddl: `ALTER TABLE \`sharepoint_migrated_items\` ADD COLUMN \`sp_last_modified\` timestamp NULL` },
    { table: 'sharepoint_migrations', column: 'updated_items', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`updated_items\` int NOT NULL DEFAULT 0` },
    // SharePoint : progression du parcours (barre en octets inutile en passe delta)
    { table: 'sharepoint_migrations', column: 'scanned_items', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`scanned_items\` int NOT NULL DEFAULT 0` },
    // SharePoint : archivage des migrations terminées (même convention que `migrations`)
    { table: 'sharepoint_migrations', column: 'archived', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`archived\` int NOT NULL DEFAULT 0` },
    { table: 'sharepoint_migrations', column: 'archived_at', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`archived_at\` timestamp NULL` },
    // SharePoint : libellé libre de la migration (repli sur le nom du Shared Drive)
    { table: 'sharepoint_migrations', column: 'label', ddl: `ALTER TABLE \`sharepoint_migrations\` ADD COLUMN \`label\` varchar(200)` },
    // SharePoint : marqueur « touché par ce run » pour lister le contenu d'une passe
    { table: 'sharepoint_migrated_items', column: 'synced_at', ddl: `ALTER TABLE \`sharepoint_migrated_items\` ADD COLUMN \`synced_at\` timestamp NULL` },
    // Sens du parcours mail ('desc' = récents d'abord par défaut, 'asc' = anciens d'abord)
    { table: 'migrations', column: 'mail_order', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_order\` varchar(4) NOT NULL DEFAULT 'desc'` },
    // Plafond du run en jours (passe « anciens » bornée à J-N ; null = pas de plafond)
    { table: 'migrations', column: 'mail_before_days', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`mail_before_days\` int` },
    // Accounts : send-as séparé de l'alias (étape 7)
    { table: 'account_creations', column: 'step_send_as', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`step_send_as\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    // Accounts : import annuaire ONELA dans les contacts Google (étape 8)
    { table: 'account_creations', column: 'step_contacts_onela', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`step_contacts_onela\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    // Accounts : délégations Gmail sur boîtes partagées migrées (étape 9)
    { table: 'account_creations', column: 'step_delegations', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`step_delegations\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'account_creations', column: 'delegate_mailboxes', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`delegate_mailboxes\` text` },
    { table: 'account_creations', column: 'delegations_error', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`delegations_error\` text` },
    // Accounts : boîte partagée de l'agence (pré-cochage de la délégation)
    { table: 'agencies', column: 'mailbox', ddl: `ALTER TABLE \`agencies\` ADD COLUMN \`mailbox\` varchar(320)` },
    // Accounts : attribution de licence Google (auto-attribution OU coupée)
    { table: 'account_creations', column: 'step_license', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`step_license\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'account_creations', column: 'license_product_id', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`license_product_id\` varchar(64)` },
    { table: 'account_creations', column: 'license_sku_id', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`license_sku_id\` varchar(64)` },
    { table: 'account_creations', column: 'license_sku_name', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`license_sku_name\` varchar(128)` },
    { table: 'account_creations', column: 'license_error', ddl: `ALTER TABLE \`account_creations\` ADD COLUMN \`license_error\` text` },
    // Boîtes partagées : nouveau mode « compte Google classique » (licence Business
    // Plus hors app + délégations Gmail). Les migrations existantes restent 'group'.
    { table: 'shared_migrations', column: 'mode', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`mode\` enum('group','account') NOT NULL DEFAULT 'group'` },
    { table: 'shared_migrations', column: 'target_user_email', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`target_user_email\` varchar(255)` },
    { table: 'shared_migrations', column: 'target_user_alias', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`target_user_alias\` varchar(255)` },
    { table: 'shared_migrations', column: 'target_display_name', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`target_display_name\` varchar(255)` },
    { table: 'shared_migrations', column: 'target_user_id', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`target_user_id\` varchar(255)` },
    { table: 'shared_migrations', column: 'target_password', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`target_password\` varchar(255)` },
    { table: 'shared_migrations', column: 'step_create_account', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`step_create_account\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'shared_migrations', column: 'create_account_error', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`create_account_error\` text` },
    { table: 'shared_migrations', column: 'step_license', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`step_license\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'shared_migrations', column: 'license_ack_at', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`license_ack_at\` timestamp NULL` },
    { table: 'shared_migrations', column: 'license_ack_by', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`license_ack_by\` varchar(255)` },
    { table: 'shared_migrations', column: 'step_alias_send_as', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`step_alias_send_as\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'shared_migrations', column: 'alias_send_as_error', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`alias_send_as_error\` text` },
    { table: 'shared_migrations', column: 'step_delegates', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`step_delegates\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'shared_migrations', column: 'delegates_error', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`delegates_error\` text` },
    { table: 'shared_migrations', column: 'archived', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`archived\` int NOT NULL DEFAULT 0` },
    { table: 'shared_migrations', column: 'archived_at', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`archived_at\` timestamp NULL` },
    { table: 'shared_mailbox_delegates', column: 'verification_status', ddl: `ALTER TABLE \`shared_mailbox_delegates\` ADD COLUMN \`verification_status\` varchar(20)` },
    // Id Gmail du message importé (mode account ; null en mode group)
    { table: 'shared_migrated_messages', column: 'gmail_message_id', ddl: `ALTER TABLE \`shared_migrated_messages\` ADD COLUMN \`gmail_message_id\` varchar(255)` },
    // Attribution de licence Google Workspace
    { table: 'migrations', column: 'step_license', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`step_license\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending'` },
    { table: 'migrations', column: 'license_sku_id', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`license_sku_id\` varchar(64)` },
    { table: 'migrations', column: 'license_sku_name', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`license_sku_name\` varchar(128)` },
    { table: 'migrations', column: 'license_error', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`license_error\` text` },
    // Attribution de licence depuis l'app pour une BAL partagée (License Manager)
    { table: 'shared_migrations', column: 'license_sku_id', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`license_sku_id\` varchar(64)` },
    { table: 'shared_migrations', column: 'license_sku_name', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`license_sku_name\` varchar(128)` },
    { table: 'shared_migrations', column: 'license_error', ddl: `ALTER TABLE \`shared_migrations\` ADD COLUMN \`license_error\` text` },
    // Envoi des accès (login + mdp temporaire) à l'utilisateur migré
    { table: 'migrations', column: 'credentials_sent_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`credentials_sent_at\` timestamp NULL` },
    { table: 'migrations', column: 'signature_applied_at', ddl: `ALTER TABLE \`migrations\` ADD COLUMN \`signature_applied_at\` timestamp NULL` },
    // Migration des postes : derniers utilisateurs connectés selon Intune
    // Migration des postes, lot 3 : bascule (réinstallation propre)
    { table: 'device_migrations', column: 'migration_status', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_status\` varchar(20)` },
    { table: 'device_migrations', column: 'migration_mode', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_mode\` varchar(20)` },
    { table: 'device_migrations', column: 'migration_requested_by', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_requested_by\` varchar(255)` },
    { table: 'device_migrations', column: 'migration_requested_at', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_requested_at\` timestamp NULL` },
    { table: 'device_migrations', column: 'migration_updated_at', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_updated_at\` timestamp NULL` },
    { table: 'device_migrations', column: 'migration_error', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_error\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` },
    { table: 'device_migrations', column: 'migration_steps', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_steps\` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` },
    { table: 'device_migrations', column: 'breakglass_password', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`breakglass_password\` varchar(64)` },
    { table: 'device_migrations', column: 'migration_token_hash', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_token_hash\` varchar(64)` },
    { table: 'device_migrations', column: 'hardware_hash', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`hardware_hash\` mediumtext` },
    { table: 'device_migrations', column: 'target_name', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`target_name\` varchar(15)` },
    { table: 'device_migrations', column: 'migration_prompt_user', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_prompt_user\` int NOT NULL DEFAULT 1` },
    { table: 'device_migrations', column: 'migration_snoozes', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_snoozes\` int NOT NULL DEFAULT 0` },
    { table: 'device_migrations', column: 'migration_onela_device_ids', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_onela_device_ids\` text` },
    { table: 'device_migrations', column: 'migration_profile_map', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`migration_profile_map\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` },
    { table: 'device_migrations', column: 'ouihelp_device_name', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`ouihelp_device_name\` varchar(255)` },
    { table: 'device_migrations', column: 'deleted_at', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`deleted_at\` timestamp NULL` },
    { table: 'device_migrations', column: 'deleted_by', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`deleted_by\` varchar(255)` },
    { table: 'device_agents', column: 'last_contact_at', ddl: `ALTER TABLE \`device_agents\` ADD COLUMN \`last_contact_at\` timestamp NULL` },
    { table: 'device_migrations', column: 'intune_logons', ddl: `ALTER TABLE \`device_migrations\` ADD COLUMN \`intune_logons\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` },
  ]
  for (const p of columnPatches) {
    try {
      if (await columnExists(p.table, p.column)) {
        console.log(`[migrate] Patch skipped (column exists): ${p.table}.${p.column}`)
        continue
      }
      await runDdl(p.ddl)
      console.log(`[migrate] Patch OK: ${p.table}.${p.column}`)
    } catch (err) {
      console.error(`[migrate] Patch failed: ${p.table}.${p.column} →`, err instanceof Error ? err.message : String(err))
    }
  }

  // Les colonnes « groupe » deviennent optionnelles : en mode 'account' la cible
  // est un compte Google, pas un groupe. Rendre NULLABLE est rétro-compatible
  // (l'ancien code continue d'écrire une valeur).
  const nullablePatches: Array<{ table: string; column: string; ddl: string }> = [
    { table: 'shared_migrations', column: 'target_group_email', ddl: `ALTER TABLE \`shared_migrations\` MODIFY COLUMN \`target_group_email\` varchar(255) NULL` },
    { table: 'shared_migrations', column: 'target_group_name', ddl: `ALTER TABLE \`shared_migrations\` MODIFY COLUMN \`target_group_name\` varchar(255) NULL` },
  ]
  for (const p of nullablePatches) {
    try {
      if (!(await columnExists(p.table, p.column))) continue
      if (await columnIsNullable(p.table, p.column)) continue
      await runDdl(p.ddl)
      console.log(`[migrate] Patch OK (nullable): ${p.table}.${p.column}`)
    } catch (err) {
      console.error(`[migrate] Patch failed (nullable): ${p.table}.${p.column} →`, err instanceof Error ? err.message : String(err))
    }
  }

  // Ajout de valeurs d'enum : additif (aucune valeur existante n'est retirée), donc
  // l'ancien code continue de fonctionner sur la colonne élargie.
  const enumValuePatches: Array<{ table: string; column: string; value: string; ddl: string }> = [
    {
      table: 'shared_migrations',
      column: 'step_mail_import',
      value: 'paused',
      ddl:
        `ALTER TABLE \`shared_migrations\` MODIFY COLUMN \`step_mail_import\` ` +
        `enum('pending','running','success','error','skipped','paused') NOT NULL DEFAULT 'pending'`,
    },
    {
      table: 'device_migrations',
      column: 'join_type',
      value: 'ad_only',
      ddl:
        `ALTER TABLE \`device_migrations\` MODIFY COLUMN \`join_type\` ` +
        `enum('entra_joined','hybrid','registered','ad_only','unknown') NOT NULL DEFAULT 'unknown'`,
    },
  ]
  // device_agents.machine_guid porte désormais « MachineGuid|N° de série » (PC clonés)
  try {
    const type = await columnType('device_agents', 'machine_guid')
    if (type && type !== 'varchar(160)') {
      await runDdl('ALTER TABLE `device_agents` MODIFY COLUMN `machine_guid` varchar(160) NOT NULL')
      console.log('[migrate] Patch OK: device_agents.machine_guid → varchar(160)')
    }
  } catch (err) {
    console.error('[migrate] Patch failed: device_agents.machine_guid →', err instanceof Error ? err.message : String(err))
  }

  for (const p of enumValuePatches) {
    try {
      const type = await columnType(p.table, p.column)
      if (!type) continue
      if (type.includes(`'${p.value}'`)) continue
      await runDdl(p.ddl)
      console.log(`[migrate] Patch OK (enum +${p.value}): ${p.table}.${p.column}`)
    } catch (err) {
      console.error(`[migrate] Patch failed (enum +${p.value}): ${p.table}.${p.column} →`, err instanceof Error ? err.message : String(err))
    }
  }

  // Les migrations legacy (mode 'group') n'ont pas d'étape « compte » : on les
  // marque 'skipped' une bonne fois pour que l'UI ne les affiche pas en attente.
  try {
    if (await columnExists('shared_migrations', 'step_create_account')) {
      await db.execute(
        sql.raw(
          `UPDATE \`shared_migrations\` SET \`step_create_account\`='skipped', \`step_license\`='skipped', ` +
            `\`step_alias_send_as\`='skipped', \`step_delegates\`='skipped' ` +
            `WHERE \`mode\`='group' AND \`step_create_account\`='pending'`,
        ),
      )
    }
  } catch (err) {
    console.error('[migrate] Backfill étapes shared_migrations legacy échoué:', err instanceof Error ? err.message : String(err))
  }

  // Conversions charset pour supporter les emojis (utf8mb4)
  // Rejoués jusqu'ici à CHAQUE démarrage : un MODIFY COLUMN sur migrated_messages
  // (la plus grosse table) pour rien. On ne l'applique plus que si la colonne
  // n'est pas encore en utf8mb4.
  const charsetPatches: Array<{ desc: string; table: string; column: string; ddl: string }> = [
    { desc: 'migrated_messages.subject → utf8mb4', table: 'migrated_messages', column: 'subject', ddl: `ALTER TABLE \`migrated_messages\` MODIFY COLUMN \`subject\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` },
    { desc: 'migrated_messages.error_details → utf8mb4', table: 'migrated_messages', column: 'error_details', ddl: `ALTER TABLE \`migrated_messages\` MODIFY COLUMN \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` },
  ]
  for (const p of charsetPatches) {
    try {
      const info = await columnInfo(p.table, p.column)
      if (!info || info.charset === 'utf8mb4') continue
      await runDdl(p.ddl)
      console.log(`[migrate] Charset patch OK: ${p.desc}`)
    } catch (err) {
      console.error(`[migrate] Charset patch failed: ${p.desc} →`, err instanceof Error ? err.message : String(err))
    }
  }

  // Tables à créer
  const tablePatches: Array<{ table: string; ddl: string }> = [
    {
      table: 'migrated_messages',
      ddl: `CREATE TABLE \`migrated_messages\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`migration_id\` varchar(36) NOT NULL,
        \`graph_message_id\` varchar(255) NOT NULL,
        \`internet_message_id\` varchar(1000),
        \`gmail_message_id\` varchar(255),
        \`status\` enum('success','error','skipped') NOT NULL,
        \`error_details\` text,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`migrated_messages_unique\` (\`migration_id\`, \`graph_message_id\`),
        KEY \`idx_migration_id\` (\`migration_id\`)
      )`,
    },
    {
      table: 'migrated_events',
      ddl: `CREATE TABLE \`migrated_events\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`migration_id\` varchar(36) NOT NULL,
        \`graph_event_id\` varchar(255) NOT NULL,
        \`ical_uid\` varchar(1000),
        \`google_event_id\` varchar(1024),
        \`status\` enum('success','error','skipped') NOT NULL,
        \`error_details\` text,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`migrated_events_unique\` (\`migration_id\`, \`graph_event_id\`),
        KEY \`idx_event_migration_id\` (\`migration_id\`)
      )`,
    },
    {
      table: 'migrated_contacts',
      ddl: `CREATE TABLE \`migrated_contacts\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`migration_id\` varchar(36) NOT NULL,
        \`graph_contact_id\` varchar(255) NOT NULL,
        \`google_resource_name\` varchar(255),
        \`status\` enum('success','error','skipped') NOT NULL,
        \`error_details\` text,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`migrated_contacts_unique\` (\`migration_id\`, \`graph_contact_id\`),
        KEY \`idx_contact_migration_id\` (\`migration_id\`)
      )`,
    },
    {
      table: 'migration_targets',
      ddl: `CREATE TABLE \`migration_targets\` (
        \`id\` varchar(36) NOT NULL,
        \`onela_upn\` varchar(255) NOT NULL,
        \`display_name\` varchar(255) NOT NULL,
        \`department\` varchar(255),
        \`office\` varchar(255),
        \`status\` enum('pending','in_progress','done') NOT NULL DEFAULT 'pending',
        \`migration_id\` varchar(36),
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`migration_targets_upn_unique\` (\`onela_upn\`),
        KEY \`idx_target_status\` (\`status\`),
        KEY \`idx_target_department\` (\`department\`),
        KEY \`idx_target_office\` (\`office\`)
      )`,
    },
    {
      table: 'cached_users',
      ddl: `CREATE TABLE \`cached_users\` (
        \`id\` varchar(36) NOT NULL,
        \`source\` enum('ouihelp','onela','google') NOT NULL,
        \`upn\` varchar(255) NOT NULL,
        \`display_name\` varchar(255),
        \`department\` varchar(255),
        \`job_title\` varchar(255),
        \`account_enabled\` int NOT NULL DEFAULT 1,
        \`synced_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        KEY \`idx_users_source\` (\`source\`),
        KEY \`idx_users_upn\` (\`upn\`)
      )`,
    },
    {
      table: 'cached_devices',
      ddl: `CREATE TABLE \`cached_devices\` (
        \`id\` varchar(36) NOT NULL,
        \`source\` enum('ouihelp','onela') NOT NULL,
        \`device_name\` varchar(255),
        \`operating_system\` varchar(100),
        \`os_version\` varchar(100),
        \`device_type\` varchar(100),
        \`compliance_state\` enum('compliant','noncompliant','unknown','notApplicable','inGracePeriod','configManager') NOT NULL DEFAULT 'unknown',
        \`user_principal_name\` varchar(255),
        \`user_display_name\` varchar(255),
        \`last_sync_date_time\` timestamp NULL,
        \`enrolled_date_time\` timestamp NULL,
        \`synced_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        KEY \`idx_devices_source\` (\`source\`),
        KEY \`idx_devices_compliance\` (\`compliance_state\`)
      )`,
    },
    {
      table: 'sync_status',
      ddl: `CREATE TABLE \`sync_status\` (
        \`id\` varchar(50) NOT NULL,
        \`last_sync_at\` timestamp NULL,
        \`user_count\` int NOT NULL DEFAULT 0,
        \`device_count\` int NOT NULL DEFAULT 0,
        \`status\` varchar(50) NOT NULL DEFAULT 'idle',
        \`error\` varchar(500),
        PRIMARY KEY (\`id\`)
      )`,
    },
    {
      table: 'shared_migrations',
      ddl: `CREATE TABLE \`shared_migrations\` (
        \`id\` varchar(36) NOT NULL,
        \`onela_user_id\` varchar(255) NOT NULL,
        \`onela_upn\` varchar(255) NOT NULL,
        \`onela_email\` varchar(255) NOT NULL,
        \`onela_display_name\` varchar(255) NOT NULL,
        \`target_group_email\` varchar(255) NOT NULL,
        \`target_group_name\` varchar(255) NOT NULL,
        \`target_group_id\` varchar(255),
        \`step_create_group\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`create_group_error\` text,
        \`step_mail_import\` enum('pending','running','success','error','skipped','paused') NOT NULL DEFAULT 'pending',
        \`mail_total\` int NOT NULL DEFAULT 0,
        \`mail_migrated\` int NOT NULL DEFAULT 0,
        \`mail_failed\` int NOT NULL DEFAULT 0,
        \`mail_error\` text,
        \`mail_started_at\` timestamp NULL,
        \`mail_finished_at\` timestamp NULL,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_shared_step_mail\` (\`step_mail_import\`),
        KEY \`idx_shared_step_group\` (\`step_create_group\`)
      )`,
    },
    {
      table: 'shared_migrated_messages',
      ddl: `CREATE TABLE \`shared_migrated_messages\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`shared_migration_id\` varchar(36) NOT NULL,
        \`graph_message_id\` varchar(255) NOT NULL,
        \`internet_message_id\` varchar(1000),
        \`subject\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`received_at\` timestamp NULL,
        \`status\` enum('success','error','skipped') NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`shared_migrated_messages_unique\` (\`shared_migration_id\`, \`graph_message_id\`),
        KEY \`idx_shared_msg_migration_id\` (\`shared_migration_id\`)
      )`,
    },
    {
      table: 'shared_mailbox_delegates',
      ddl: `CREATE TABLE \`shared_mailbox_delegates\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`shared_migration_id\` varchar(36) NOT NULL,
        \`source_upn\` varchar(255),
        \`google_email\` varchar(255) NOT NULL,
        \`display_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`status\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`shared_mailbox_delegates_unique\` (\`shared_migration_id\`, \`google_email\`),
        KEY \`idx_shared_delegates_migration_id\` (\`shared_migration_id\`)
      )`,
    },
    {
      table: 'budget_items',
      ddl: `CREATE TABLE \`budget_items\` (
        \`id\` varchar(36) NOT NULL,
        \`name\` varchar(255) NOT NULL,
        \`vendor\` varchar(255),
        \`category\` enum('cloud','saas','hardware','license','support','telecom','other') NOT NULL DEFAULT 'other',
        \`quantity\` int NOT NULL DEFAULT 1,
        \`unit_cost\` decimal(12,2),
        \`amount\` decimal(12,2) NOT NULL DEFAULT 0,
        \`currency\` varchar(3) NOT NULL DEFAULT 'EUR',
        \`billing_cycle\` enum('monthly','quarterly','annual','one_time') NOT NULL DEFAULT 'annual',
        \`contract_start\` date,
        \`contract_end\` date,
        \`auto_renewal\` int NOT NULL DEFAULT 0,
        \`renewal_alert_days\` int NOT NULL DEFAULT 60,
        \`status\` enum('active','expiring_soon','expired','cancelled') NOT NULL DEFAULT 'active',
        \`billing_entity\` enum('BALM','NHS','NHS PACA','ONELA Services','ONELA SAS','Colisee Domicile'),
        \`notes\` text,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_budget_status\` (\`status\`),
        KEY \`idx_budget_category\` (\`category\`),
        KEY \`idx_budget_contract_end\` (\`contract_end\`)
      )`,
    },
    {
      table: 'onela_contacts',
      ddl: `CREATE TABLE \`onela_contacts\` (
        \`id\` varchar(36) NOT NULL,
        \`given_name\` varchar(255),
        \`family_name\` varchar(255),
        \`organization\` varchar(255),
        \`title\` varchar(255),
        \`email\` varchar(255) NOT NULL,
        \`phone\` varchar(64),
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`onela_contacts_email_unique\` (\`email\`)
      )`,
    },
    {
      table: 'license_quotas',
      ddl: `CREATE TABLE \`license_quotas\` (
        \`sku_id\` varchar(64) NOT NULL,
        \`total_seats\` int NOT NULL,
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        \`updated_by\` varchar(255),
        PRIMARY KEY (\`sku_id\`)
      )`,
    },
    {
      table: 'sharepoint_migrations',
      ddl: `CREATE TABLE \`sharepoint_migrations\` (
        \`id\` varchar(36) NOT NULL,
        \`site_url\` varchar(1000) NOT NULL,
        \`site_id\` varchar(500) NOT NULL,
        \`site_name\` varchar(500) NOT NULL,
        \`drive_id\` varchar(500) NOT NULL,
        \`drive_name\` varchar(500) NOT NULL,
        \`root_item_id\` varchar(500),
        \`root_path\` varchar(1000),
        \`selected_roots\` text,
        \`label\` varchar(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`gd_shared_drive_id\` varchar(255),
        \`gd_shared_drive_name\` varchar(500) NOT NULL,
        \`status\` enum('pending','running','paused','success','error') NOT NULL DEFAULT 'pending',
        \`total_items\` int NOT NULL DEFAULT 0,
        \`migrated_items\` int NOT NULL DEFAULT 0,
        \`failed_items\` int NOT NULL DEFAULT 0,
        \`skipped_items\` int NOT NULL DEFAULT 0,
        \`total_bytes\` bigint NOT NULL DEFAULT 0,
        \`migrated_bytes\` bigint NOT NULL DEFAULT 0,
        \`processed_bytes\` bigint NOT NULL DEFAULT 0,
        \`updated_items\` int NOT NULL DEFAULT 0,
        \`scanned_items\` int NOT NULL DEFAULT 0,
        \`archived\` int NOT NULL DEFAULT 0,
        \`archived_at\` timestamp NULL,
        \`migrate_versions\` boolean NOT NULL DEFAULT true,
        \`max_versions\` int NOT NULL DEFAULT 5,
        \`analyze_only\` boolean NOT NULL DEFAULT false,
        \`analysis_result\` text,
        \`error_details\` text,
        \`started_at\` timestamp NULL,
        \`finished_at\` timestamp NULL,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_sp_migration_status\` (\`status\`)
      )`,
    },
    {
      table: 'account_creations',
      ddl: `CREATE TABLE \`account_creations\` (
        \`id\` varchar(36) NOT NULL,
        \`first_name\` varchar(255) NOT NULL,
        \`last_name\` varchar(255) NOT NULL,
        \`display_name\` varchar(255) NOT NULL,
        \`onela_upn\` varchar(255) NOT NULL,
        \`goh_upn\` varchar(255) NOT NULL,
        \`goh_user_id\` varchar(255),
        \`routing_address\` varchar(255) NOT NULL,
        \`temp_password\` varchar(255),
        \`assignment_type\` enum('Siège','Agence') NOT NULL,
        \`department\` varchar(255),
        \`job_title\` varchar(255),
        \`manager_upn\` varchar(255),
        \`office_location\` varchar(255),
        \`state\` varchar(255),
        \`street_address\` varchar(500),
        \`postal_code\` varchar(20),
        \`city\` varchar(255),
        \`step_create_goh\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_set_attributes\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_onela_routing\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_google_provision\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_ou_move\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_license\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`license_product_id\` varchar(64),
        \`license_sku_id\` varchar(64),
        \`license_sku_name\` varchar(128),
        \`license_error\` text,
        \`step_new_format\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_send_as\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_contacts_onela\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`step_delegations\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`delegate_mailboxes\` text,
        \`delegations_error\` text,
        \`error_details\` text,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`account_creations_goh_upn_unique\` (\`goh_upn\`),
        KEY \`idx_account_created\` (\`created_at\`)
      )`,
    },
    {
      table: 'agencies',
      ddl: `CREATE TABLE \`agencies\` (
        \`id\` varchar(36) NOT NULL,
        \`name\` varchar(255) NOT NULL,
        \`trigramme\` varchar(20) NOT NULL,
        \`region\` varchar(100) NOT NULL,
        \`address\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`postal_code\` varchar(20) NOT NULL,
        \`city\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`mailbox\` varchar(320),
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`agencies_name_unique\` (\`name\`)
      )`,
    },
    {
      table: 'sharepoint_migrated_items',
      ddl: `CREATE TABLE \`sharepoint_migrated_items\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`migration_id\` varchar(36) NOT NULL,
        \`sp_item_id\` varchar(500) NOT NULL,
        \`parent_sp_item_id\` varchar(500),
        \`name\` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`sp_path\` varchar(1500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`is_folder\` boolean NOT NULL DEFAULT false,
        \`size_bytes\` bigint,
        \`gd_file_id\` varchar(255),
        \`status\` enum('success','error','skipped') NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`sp_last_modified\` timestamp NULL,
        \`synced_at\` timestamp NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`sharepoint_migrated_items_unique\` (\`migration_id\`, \`sp_item_id\`),
        KEY \`sharepoint_migrated_items_migration_idx\` (\`migration_id\`)
      )`,
    },
    {
      table: 'ximi_migrations',
      ddl: `CREATE TABLE \`ximi_migrations\` (
        \`id\` varchar(36) NOT NULL,
        \`label\` varchar(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`source_site_url\` varchar(1000) NOT NULL,
        \`source_site_id\` varchar(500) NOT NULL,
        \`source_site_name\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`source_drive_id\` varchar(500),
        \`source_drive_name\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`target_site_url\` varchar(1000),
        \`target_site_id\` varchar(500),
        \`target_site_name\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`target_site_alias\` varchar(200),
        \`target_drive_id\` varchar(500),
        \`target_preexisting\` boolean NOT NULL DEFAULT false,
        \`site_status\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`site_error\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`dynamic_group_name\` varchar(300) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`dynamic_group_id\` varchar(100),
        \`dynamic_groups\` text,
        \`permission_status\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`permission_error\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`folder_permissions\` text,
        \`folder_permission_status\` enum('pending','running','success','error','skipped') NOT NULL DEFAULT 'pending',
        \`folder_permission_error\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`status\` enum('pending','running','paused','success','error') NOT NULL DEFAULT 'pending',
        \`analyze_only\` boolean NOT NULL DEFAULT false,
        \`total_items\` int NOT NULL DEFAULT 0,
        \`migrated_items\` int NOT NULL DEFAULT 0,
        \`updated_items\` int NOT NULL DEFAULT 0,
        \`deleted_items\` int NOT NULL DEFAULT 0,
        \`moved_items\` int NOT NULL DEFAULT 0,
        \`failed_items\` int NOT NULL DEFAULT 0,
        \`skipped_items\` int NOT NULL DEFAULT 0,
        \`scanned_items\` int NOT NULL DEFAULT 0,
        \`total_bytes\` bigint NOT NULL DEFAULT 0,
        \`migrated_bytes\` bigint NOT NULL DEFAULT 0,
        \`processed_bytes\` bigint NOT NULL DEFAULT 0,
        \`delta_token\` text,
        \`last_delta_at\` timestamp NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`started_at\` timestamp NULL,
        \`finished_at\` timestamp NULL,
        \`archived\` int NOT NULL DEFAULT 0,
        \`archived_at\` timestamp NULL,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`ximi_migrations_source_idx\` (\`source_site_id\`)
      )`,
    },
    {
      table: 'ximi_migrated_items',
      ddl: `CREATE TABLE \`ximi_migrated_items\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`migration_id\` varchar(36) NOT NULL,
        \`sp_item_id\` varchar(500) NOT NULL,
        \`parent_sp_item_id\` varchar(500),
        \`name\` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`sp_path\` varchar(1500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`is_folder\` boolean NOT NULL DEFAULT false,
        \`size_bytes\` bigint,
        \`target_item_id\` varchar(500),
        \`status\` enum('success','error','skipped','deleted') NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`sp_last_modified\` timestamp NULL,
        \`synced_at\` timestamp NULL,
        \`deleted_at\` timestamp NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`ximi_migrated_items_unique\` (\`migration_id\`, \`sp_item_id\`),
        KEY \`ximi_migrated_items_migration_idx\` (\`migration_id\`)
      )`,
    },
    {
      table: 'offboarding_actions',
      ddl: `CREATE TABLE \`offboarding_actions\` (
        \`id\` varchar(36) NOT NULL,
        \`target_email\` varchar(255) NOT NULL,
        \`target_display_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`action\` enum('reset_password','add_delegate','remove_delegate') NOT NULL,
        \`detail\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`status\` enum('success','error') NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        KEY \`idx_offboarding_target\` (\`target_email\`),
        KEY \`idx_offboarding_created\` (\`created_at\`)
      )`,
    },
    {
      table: 'mailbox_delegation_actions',
      ddl: `CREATE TABLE \`mailbox_delegation_actions\` (
        \`id\` varchar(36) NOT NULL,
        \`mailbox_email\` varchar(255) NOT NULL,
        \`mailbox_display_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`action\` enum('add_delegate','remove_delegate') NOT NULL,
        \`delegate_email\` varchar(255) NOT NULL,
        \`status\` enum('success','error') NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        KEY \`idx_mailbox_delegation_mailbox\` (\`mailbox_email\`),
        KEY \`idx_mailbox_delegation_created\` (\`created_at\`)
      )`,
    },
    {
      table: 'distribution_list_actions',
      ddl: `CREATE TABLE \`distribution_list_actions\` (
        \`id\` varchar(36) NOT NULL,
        \`list_email\` varchar(255) NOT NULL,
        \`list_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`action\` enum('create_group','add_alias','copy_members') NOT NULL,
        \`google_group_email\` varchar(255) NOT NULL,
        \`detail\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`status\` enum('success','error') NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`initiated_by\` varchar(255) NOT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        KEY \`idx_distribution_list_email\` (\`list_email\`),
        KEY \`idx_distribution_list_created\` (\`created_at\`)
      )`,
    },
    {
      table: 'device_migrations',
      ddl: `CREATE TABLE \`device_migrations\` (
        \`id\` varchar(36) NOT NULL,
        \`device_key\` varchar(120) NOT NULL,
        \`display_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`serial_number\` varchar(100),
        \`manufacturer\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`model\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`os_version\` varchar(100),
        \`join_type\` enum('entra_joined','hybrid','registered','ad_only','unknown') NOT NULL DEFAULT 'unknown',
        \`onela_entra_device_id\` varchar(36),
        \`onela_entra_objects\` text,
        \`onela_entra_last_sign_in\` timestamp NULL,
        \`onela_intune_id\` varchar(36),
        \`onela_intune_last_sync\` timestamp NULL,
        \`onela_management_agent\` varchar(50),
        \`onela_autopilot_id\` varchar(64),
        \`onela_autopilot_group_tag\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`onela_user_upn\` varchar(255),
        \`onela_user_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`onela_office_location\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`onela_department\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`intune_logons\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`is_encrypted\` int,
        \`free_storage_gb\` int,
        \`total_storage_gb\` int,
        \`bitlocker_keys_onela\` int,
        \`ouihelp_intune_id\` varchar(36),
        \`ouihelp_entra_device_id\` varchar(36),
        \`ouihelp_autopilot_id\` varchar(64),
        \`ouihelp_last_sync\` timestamp NULL,
        \`ouihelp_user_upn\` varchar(255),
        \`ouihelp_device_name\` varchar(255),
        \`migration_status\` varchar(20),
        \`migration_mode\` varchar(20),
        \`migration_requested_by\` varchar(255),
        \`migration_requested_at\` timestamp NULL,
        \`migration_updated_at\` timestamp NULL,
        \`migration_error\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`migration_steps\` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`breakglass_password\` varchar(64),
        \`migration_token_hash\` varchar(64),
        \`hardware_hash\` mediumtext,
        \`target_name\` varchar(15),
        \`migration_prompt_user\` int NOT NULL DEFAULT 1,
        \`migration_snoozes\` int NOT NULL DEFAULT 0,
        \`migration_profile_map\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`migration_onela_device_ids\` text,
        \`excluded\` int NOT NULL DEFAULT 0,
        \`exclude_reason\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`deleted_at\` timestamp NULL,
        \`deleted_by\` varchar(255),
        \`first_seen_at\` timestamp NOT NULL DEFAULT (now()),
        \`last_seen_at\` timestamp NOT NULL DEFAULT (now()),
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uq_device_migrations_key\` (\`device_key\`),
        KEY \`idx_device_migrations_serial\` (\`serial_number\`),
        KEY \`idx_device_migrations_entra\` (\`onela_entra_device_id\`)
      )`,
    },
    {
      table: 'device_migration_packages',
      ddl: `CREATE TABLE \`device_migration_packages\` (
        \`id\` varchar(36) NOT NULL,
        \`file_name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`size_bytes\` int NOT NULL,
        \`sha256\` varchar(64) NOT NULL,
        \`content\` mediumtext NOT NULL,
        \`token_expires_at\` timestamp NULL,
        \`uploaded_by\` varchar(255) NOT NULL,
        \`uploaded_at\` timestamp NOT NULL DEFAULT (now()),
        \`active\` int NOT NULL DEFAULT 1,
        PRIMARY KEY (\`id\`)
      )`,
    },
    {
      table: 'device_app_rules',
      ddl: `CREATE TABLE \`device_app_rules\` (
        \`app_key\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`keep\` int NOT NULL,
        \`updated_by\` varchar(255) NOT NULL,
        \`updated_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`app_key\`)
      )`,
    },
    {
      table: 'device_agents',
      ddl: `CREATE TABLE \`device_agents\` (
        \`id\` varchar(36) NOT NULL,
        \`machine_guid\` varchar(160) NOT NULL,
        \`device_migration_id\` varchar(36),
        \`token_hash\` varchar(64),
        \`hostname\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`serial_number\` varchar(100),
        \`agent_version\` varchar(20),
        \`report\` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`remote_ip\` varchar(64),
        \`first_checkin_at\` timestamp NOT NULL DEFAULT (now()),
        \`last_checkin_at\` timestamp NOT NULL DEFAULT (now()),
        \`last_contact_at\` timestamp NULL,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uq_device_agents_machine\` (\`machine_guid\`),
        KEY \`idx_device_agents_device\` (\`device_migration_id\`)
      )`,
    },
    {
      table: 'domain_cutover_runs',
      ddl: `CREATE TABLE \`domain_cutover_runs\` (
        \`id\` varchar(36) NOT NULL,
        \`kind\` enum('simulation','execution') NOT NULL,
        \`status\` enum('running','done','error','interrupted') NOT NULL,
        \`phase\` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`total\` int NOT NULL DEFAULT 0,
        \`processed\` int NOT NULL DEFAULT 0,
        \`success\` int NOT NULL DEFAULT 0,
        \`errors\` int NOT NULL DEFAULT 0,
        \`skipped\` int NOT NULL DEFAULT 0,
        \`manual\` int NOT NULL DEFAULT 0,
        \`initiated_by\` varchar(255) NOT NULL,
        \`error_details\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`started_at\` timestamp NOT NULL DEFAULT (now()),
        \`heartbeat_at\` timestamp NOT NULL DEFAULT (now()),
        \`finished_at\` timestamp NULL,
        PRIMARY KEY (\`id\`),
        KEY \`idx_domain_cutover_runs_started\` (\`started_at\`)
      )`,
    },
    {
      table: 'domain_cutover_actions',
      ddl: `CREATE TABLE \`domain_cutover_actions\` (
        \`id\` varchar(36) NOT NULL,
        \`run_id\` varchar(36) NOT NULL,
        \`object_kind\` enum('user','recipient','deleted_user','application','domain') NOT NULL,
        \`object_type\` varchar(80),
        \`object_id\` varchar(120),
        \`object_name\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`action\` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        \`before_value\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`after_value\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`status\` enum('planned','success','error','skipped','manual') NOT NULL,
        \`detail\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`created_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`id\`),
        KEY \`domain_cutover_actions_run_idx\` (\`run_id\`)
      )`,
    },
    {
      table: 'domain_cutover_checklist',
      ddl: `CREATE TABLE \`domain_cutover_checklist\` (
        \`item_id\` varchar(64) NOT NULL,
        \`done\` boolean NOT NULL DEFAULT false,
        \`done_by\` varchar(255),
        \`done_at\` timestamp NULL,
        \`note\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        \`updated_at\` timestamp NOT NULL DEFAULT (now()),
        PRIMARY KEY (\`item_id\`)
      )`,
    },
  ]
  for (const p of tablePatches) {
    try {
      if (await tableExists(p.table)) {
        console.log(`[migrate] Patch skipped (table exists): ${p.table}`)
        continue
      }
      await runDdl(p.ddl)
      console.log(`[migrate] Patch OK: table ${p.table}`)
    } catch (err) {
      console.error(`[migrate] Patch failed: table ${p.table} →`, err instanceof Error ? err.message : String(err))
    }
  }
}

// Seed du référentiel agences depuis ONELA_AGENCIES, uniquement si la table est vide
// (idempotent). Après seed, la source de vérité est la table (éditable via l'UI).
async function seedAgenciesIfEmpty() {
  try {
    const [rows] = (await pool.query('SELECT COUNT(*) AS n FROM `agencies`')) as [Array<{ n: number }>, unknown]
    const count = Number(rows[0]?.n ?? 0)
    if (count > 0) {
      console.log(`[migrate] Seed agences ignoré (déjà ${count} lignes)`)
      return
    }
    const entries = Object.entries(ONELA_AGENCIES)
    for (const [name, info] of entries) {
      await pool.query(
        'INSERT INTO `agencies` (`id`,`name`,`trigramme`,`region`,`address`,`postal_code`,`city`,`mailbox`) VALUES (?,?,?,?,?,?,?,?)',
        [randomUUID(), name, info.service, info.region, info.adresse, info.cp, info.ville, AGENCY_MAILBOXES[name] ?? null],
      )
    }
    console.log(`[migrate] Seed agences OK: ${entries.length} agences insérées`)
  } catch (err) {
    console.error('[migrate] Seed agences échoué:', err instanceof Error ? err.message : String(err))
  }
}

// Backfill des boîtes partagées d'agence : remplit `agencies.mailbox` là où il est
// encore vide, par nom d'agence (AGENCY_MAILBOXES). N'écrase jamais une valeur
// saisie. Idempotent — pour les bases déjà seedées avant l'ajout de la colonne.
async function backfillAgencyMailboxes() {
  try {
    let filled = 0
    for (const [name, mailbox] of Object.entries(AGENCY_MAILBOXES)) {
      const [res] = (await pool.query(
        'UPDATE `agencies` SET `mailbox` = ? WHERE `name` = ? AND (`mailbox` IS NULL OR `mailbox` = \'\')',
        [mailbox, name],
      )) as [{ affectedRows?: number }, unknown]
      filled += Number(res?.affectedRows ?? 0)
    }
    if (filled > 0) console.log(`[migrate] Backfill boîtes agences: ${filled} agence(s) renseignée(s)`)
  } catch (err) {
    console.error('[migrate] Backfill boîtes agences échoué:', err instanceof Error ? err.message : String(err))
  }
}

export async function runMigrations() {
  const migrationsFolder = path.resolve(process.cwd(), 'drizzle')
  console.log('[migrate] Running migrations from', migrationsFolder)
  try {
    await migrate(db, { migrationsFolder })
    console.log('[migrate] Migrations done')
  } catch (err) {
    console.error('[migrate] Error:', err instanceof Error ? err.message : String(err))
    throw err
  }
  await ensureSchemaPatches()
  await seedAgenciesIfEmpty()
  await backfillAgencyMailboxes()
}

// Permet d'exécuter ce fichier directement : node dist/migrate.js
if (process.argv[1]?.endsWith('migrate.js') || process.argv[1]?.endsWith('migrate.ts')) {
  runMigrations()
    .then(() => pool.end())
    .catch((err) => {
      console.error('[migrate] Failed:', err)
      process.exit(1)
    })
}
