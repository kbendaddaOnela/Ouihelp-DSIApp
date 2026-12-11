import { mysqlTable, varchar, mysqlEnum, timestamp, text } from 'drizzle-orm/mysql-core'

/**
 * Journal du module « Listes de diffusion » : groupes Google créés, alias
 * ONELA posés, membres recopiés. La vérité reste chez Google (le rapprochement
 * relit l'annuaire) ; le journal sert à l'audit. Table créée par
 * `ensureSchemaPatches` (db/migrate.ts).
 */
export const distributionListActions = mysqlTable('distribution_list_actions', {
  id: varchar('id', { length: 36 }).primaryKey(),
  listEmail: varchar('list_email', { length: 255 }).notNull(),
  listName: varchar('list_name', { length: 255 }),
  action: mysqlEnum('action', ['create_group', 'add_alias', 'copy_members']).notNull(),
  googleGroupEmail: varchar('google_group_email', { length: 255 }).notNull(),
  detail: varchar('detail', { length: 500 }),
  status: mysqlEnum('status', ['success', 'error']).notNull(),
  errorDetails: text('error_details'),
  initiatedBy: varchar('initiated_by', { length: 255 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

export type DistributionListActionRow = typeof distributionListActions.$inferSelect
