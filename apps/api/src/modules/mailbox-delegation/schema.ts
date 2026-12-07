import { mysqlTable, varchar, mysqlEnum, timestamp, text } from 'drizzle-orm/mysql-core'

/**
 * Journal des délégations de boîtes Gmail faites depuis le module « Délégation
 * des boîtes mails » (qui a donné / retiré quel accès, sur quelle boîte).
 * La vérité reste côté Gmail : le journal sert à l'audit et à retrouver les
 * boîtes déléguées depuis l'app.
 */
export const mailboxDelegationActions = mysqlTable('mailbox_delegation_actions', {
  id: varchar('id', { length: 36 }).primaryKey(),
  mailboxEmail: varchar('mailbox_email', { length: 255 }).notNull(),
  mailboxDisplayName: varchar('mailbox_display_name', { length: 255 }),
  action: mysqlEnum('action', ['add_delegate', 'remove_delegate']).notNull(),
  delegateEmail: varchar('delegate_email', { length: 255 }).notNull(),
  status: mysqlEnum('status', ['success', 'error']).notNull(),
  errorDetails: text('error_details'),
  initiatedBy: varchar('initiated_by', { length: 255 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

export type MailboxDelegationAction = typeof mailboxDelegationActions.$inferSelect
