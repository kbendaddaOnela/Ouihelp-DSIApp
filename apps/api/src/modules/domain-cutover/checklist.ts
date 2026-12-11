// État de la check-list de bascule onela.com. La liste des étapes est définie dans
// @dsi-app/shared (DOMAIN_CUTOVER_CHECKLIST) ; seules les étapes cochées ou annotées ont une ligne.
import { eq } from 'drizzle-orm'
import { CHECKLIST_AUTO_BY, planChecklistAutoUpdates, planChecklistQuickUpdates } from '@dsi-app/shared'
import type { ChecklistItemState, DomainCoverage, DomainCutoverInventory } from '@dsi-app/shared'
import { getDb } from '../../db/index'
import { domainCutoverChecklist } from './schema'
import { getQuickState } from './service'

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

/**
 * Coche (ou décoche, si c'était une coche automatique) les étapes que l'inventaire ou le contrôle
 * de couverture vient de prouver. N'empêche jamais la réponse : une erreur est seulement journalisée.
 */
export async function applyAutoChecks(source: { inventory?: DomainCutoverInventory; coverage?: DomainCoverage }) {
  try {
    const updates = planChecklistAutoUpdates(await getChecklist(), source.inventory, source.coverage)
    for (const u of updates) await updateChecklistItem(u.itemId, u.done, undefined, CHECKLIST_AUTO_BY)
  } catch (e) {
    console.error('[domain-cutover] coche automatique impossible', e)
  }
}

// Vérification légère à l'ouverture de la check-list, au plus une fois par minute : la page
// relit la check-list souvent (après chaque coche), inutile de solliciter Graph à chaque fois.
const QUICK_MIN_INTERVAL_MS = 60_000
let quickLastAt = 0
let quickRunning: Promise<void> | null = null

/**
 * Coche (ou décoche, si c'était automatique) « synchro coupée », « sous-domaines retirés » et
 * « domaine retiré » d'après deux lectures Graph, sans attendre un inventaire complet.
 * N'empêche jamais la lecture de la check-list : une erreur est seulement journalisée.
 */
export async function applyQuickAutoChecks(): Promise<void> {
  if (quickRunning) return quickRunning
  if (Date.now() - quickLastAt < QUICK_MIN_INTERVAL_MS) return
  quickRunning = (async () => {
    try {
      const updates = planChecklistQuickUpdates(await getChecklist(), await getQuickState())
      for (const u of updates) await updateChecklistItem(u.itemId, u.done, undefined, CHECKLIST_AUTO_BY)
    } catch (e) {
      console.error('[domain-cutover] vérification rapide de la check-list impossible', e)
    } finally {
      quickLastAt = Date.now()
      quickRunning = null
    }
  })()
  return quickRunning
}
