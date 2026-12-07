// État de la check-list de bascule onela.com. La liste des étapes est définie dans
// @dsi-app/shared (DOMAIN_CUTOVER_CHECKLIST) ; seules les étapes cochées ou annotées ont une ligne.
import { eq } from 'drizzle-orm'
import type { ChecklistItemState } from '@dsi-app/shared'
import { getDb } from '../../db/index'
import { domainCutoverChecklist } from './schema'

type Row = typeof domainCutoverChecklist.$inferSelect

const toState = (r: Row): ChecklistItemState => ({
  itemId: r.itemId,
  done: r.done,
  doneBy: r.doneBy,
  doneAt: r.doneAt?.toISOString() ?? null,
  note: r.note,
})

export async function getChecklist(): Promise<ChecklistItemState[]> {
  const rows = await getDb().select().from(domainCutoverChecklist)
  return rows.map(toState)
}

/** `note` absent = inchangée ; null = effacée. */
export async function updateChecklistItem(
  itemId: string,
  done: boolean,
  note: string | null | undefined,
  by: string
): Promise<ChecklistItemState> {
  const db = getDb()
  const [existing] = await db.select().from(domainCutoverChecklist).where(eq(domainCutoverChecklist.itemId, itemId))
  const values = {
    done,
    // Qui et quand : posés au moment où l'étape est cochée, effacés quand elle est décochée
    doneBy: done ? (existing?.done ? existing.doneBy : by) : null,
    doneAt: done ? (existing?.done ? existing.doneAt : new Date()) : null,
    note: note === undefined ? (existing?.note ?? null) : note,
    updatedAt: new Date(),
  }
  if (existing) await db.update(domainCutoverChecklist).set(values).where(eq(domainCutoverChecklist.itemId, itemId))
  else await db.insert(domainCutoverChecklist).values({ itemId, ...values })
  console.log(`[domain-cutover] check-list ${itemId} → ${done ? 'fait' : 'à faire'} par ${by}`)
  return toState({ itemId, ...values })
}
