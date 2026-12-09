import { mysqlTable, varchar, mysqlEnum, timestamp, text, int, index, boolean } from 'drizzle-orm/mysql-core'

/**
 * Exécutions du module « Bascule onela.com » : une simulation ou une exécution réelle du
 * renommage des objets ONELA. Les tables sont créées par `ensureSchemaPatches` (db/migrate.ts).
 *
 * `heartbeatAt` est rafraîchi à chaque objet traité : une exécution « running » dont le
 * battement date de plus de quelques minutes a été coupée (redémarrage du conteneur).
 */
export const domainCutoverRuns = mysqlTable('domain_cutover_runs', {
  id: varchar('id', { length: 36 }).primaryKey(),
  kind: mysqlEnum('kind', ['simulation', 'execution']).notNull(),
  status: mysqlEnum('status', ['running', 'done', 'error', 'interrupted']).notNull(),
  phase: varchar('phase', { length: 120 }),
  total: int('total').notNull().default(0),
  processed: int('processed').notNull().default(0),
  success: int('success').notNull().default(0),
  errors: int('errors').notNull().default(0),
  skipped: int('skipped').notNull().default(0),
  manual: int('manual').notNull().default(0),
  initiatedBy: varchar('initiated_by', { length: 255 }).notNull(),
  errorDetails: text('error_details'),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  heartbeatAt: timestamp('heartbeat_at').defaultNow().notNull(),
  finishedAt: timestamp('finished_at'),
})

/** Journal objet par objet : avant / après, résultat. */
export const domainCutoverActions = mysqlTable(
  'domain_cutover_actions',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    runId: varchar('run_id', { length: 36 }).notNull(),
    objectKind: mysqlEnum('object_kind', ['user', 'recipient', 'deleted_user', 'application', 'domain']).notNull(),
    objectType: varchar('object_type', { length: 80 }),
    objectId: varchar('object_id', { length: 120 }),
    objectName: varchar('object_name', { length: 500 }).notNull(),
    action: varchar('action', { length: 120 }).notNull(),
    before: text('before_value'),
    after: text('after_value'),
    status: mysqlEnum('status', ['planned', 'success', 'error', 'skipped', 'manual']).notNull(),
    detail: text('detail'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => ({ runIdx: index('domain_cutover_actions_run_idx').on(t.runId) })
)

export type DomainCutoverRun = typeof domainCutoverRuns.$inferSelect
export type DomainCutoverAction = typeof domainCutoverActions.$inferSelect

/** État de la check-list de bascule : une ligne par étape cochée ou annotée. */
export const domainCutoverChecklist = mysqlTable('domain_cutover_checklist', {
  itemId: varchar('item_id', { length: 64 }).primaryKey(),
  done: boolean('done').notNull().default(false),
  doneBy: varchar('done_by', { length: 255 }),
  doneAt: timestamp('done_at'),
  note: text('note'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})
