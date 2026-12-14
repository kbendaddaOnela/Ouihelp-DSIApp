import { Hono } from 'hono'
import { randomUUID } from 'crypto'
import { eq, sql, isNotNull } from 'drizzle-orm'
import { getDb } from '../../db/index'
import { authMiddleware } from '../../middleware/auth'
import { loadUserRole, requirePermission } from '../../middleware/rbac'
import type { RbacVariables } from '../../middleware/rbac'
import { onelaContacts } from './schema'
import { migrations } from '../migration/schema'
import { parseOnelaCsv, pushContactsToUser, removeContactsFromUser, pushDistributionListsToUser, getDistributionListContacts, type ParsedContact } from './service'

export const onelaContactsRouter = new Hono<{ Variables: RbacVariables }>()

onelaContactsRouter.use('*', authMiddleware, loadUserRole)

/** Ensemble (minuscules) des emails de l'annuaire ONELA — sert à cibler la suppression. */
async function loadDirectoryEmails(db: ReturnType<typeof getDb>): Promise<Set<string>> {
  const rows = await db.select({ email: onelaContacts.email }).from(onelaContacts)
  return new Set(rows.map((r) => r.email.toLowerCase()))
}

// ── Import du CSV ONELA → table onela_contacts ───────────────────────────────
onelaContactsRouter.post('/import', requirePermission('migration:write'), async (c) => {
  const db = getDb()
  const body = await c.req.json<{ csv: string }>()
  if (!body?.csv) return c.json({ error: 'csv manquant' }, 400)

  const { contacts, excluded, malformed } = parseOnelaCsv(body.csv)
  if (contacts.length === 0) {
    return c.json({ error: 'Aucun contact valide trouvé', excluded, malformed }, 400)
  }

  let inserted = 0
  let updated = 0
  for (const ct of contacts) {
    const existing = await db.select({ id: onelaContacts.id }).from(onelaContacts).where(eq(onelaContacts.email, ct.email)).limit(1)
    if (existing.length > 0) {
      await db.update(onelaContacts).set({
        givenName: ct.givenName, familyName: ct.familyName,
        organization: ct.organization, title: ct.title, phone: ct.phone,
      }).where(eq(onelaContacts.email, ct.email))
      updated++
    } else {
      await db.insert(onelaContacts).values({
        id: randomUUID(),
        givenName: ct.givenName, familyName: ct.familyName,
        organization: ct.organization, title: ct.title,
        email: ct.email, phone: ct.phone,
      })
      inserted++
    }
  }

  return c.json({ imported: contacts.length, inserted, updated, excluded, malformed })
})

// ── Nombre de contacts dans l'annuaire ───────────────────────────────────────
onelaContactsRouter.get('/stats', requirePermission('migration:read'), async (c) => {
  const db = getDb()
  const [row] = await db.select({ count: sql<number>`count(*)` }).from(onelaContacts)
  return c.json({ count: Number(row?.count ?? 0) })
})

// ── Pousser l'annuaire dans les contacts Google d'un user (via sa migration) ──
onelaContactsRouter.post('/push/:migrationId', requirePermission('migration:write'), async (c) => {
  const db = getDb()
  const [mig] = await db.select().from(migrations).where(eq(migrations.id, c.req.param('migrationId')))
  if (!mig) return c.json({ error: 'Migration introuvable' }, 404)
  if (!mig.gohUpn) return c.json({ error: 'Pas de compte Google associé' }, 400)
  const gohUpn = mig.gohUpn

  const rows = await db.select().from(onelaContacts)
  if (rows.length === 0) {
    return c.json({ error: "L'annuaire ONELA est vide — importe d'abord le CSV" }, 400)
  }

  const contacts: ParsedContact[] = rows.map((r) => ({
    givenName: r.givenName, familyName: r.familyName,
    organization: r.organization, title: r.title,
    email: r.email, phone: r.phone,
  }))

  // Lancer en background — le push de ~500 contacts peut prendre une minute
  ;(async () => {
    try {
      const result = await pushContactsToUser(gohUpn, contacts)
      console.log(`[onela-contacts] push ${gohUpn}: ${result.created} créés, ${result.skipped} déjà présents, ${result.errors} erreurs sur ${result.total}`)
    } catch (err) {
      console.error(`[onela-contacts] push ${gohUpn} échoué:`, err instanceof Error ? err.message : String(err))
    }
  })().catch(() => { /* already logged */ })

  return c.json({ message: `Intégration de ${contacts.length} contacts ONELA lancée pour ${gohUpn}`, total: contacts.length }, 202)
})

// ── Pousser les listes de diffusion ONELA dans les contacts d'un user ─────────
// Libellé dédié « Listes de diffusion ONELA ». Background (quelques dizaines de contacts).
onelaContactsRouter.post('/distribution-lists/push/:migrationId', requirePermission('migration:write'), async (c) => {
  const db = getDb()
  const [mig] = await db.select().from(migrations).where(eq(migrations.id, c.req.param('migrationId')))
  if (!mig) return c.json({ error: 'Migration introuvable' }, 404)
  if (!mig.gohUpn) return c.json({ error: 'Pas de compte Google associé' }, 400)
  const gohUpn = mig.gohUpn

  ;(async () => {
    try {
      const r = await pushDistributionListsToUser(gohUpn)
      console.log(`[onela-contacts] push LD ${gohUpn}: ${r.created} créés, ${r.skipped} déjà présents, ${r.errors} erreurs sur ${r.total}`)
    } catch (err) {
      console.error(`[onela-contacts] push LD ${gohUpn} échoué:`, err instanceof Error ? err.message : String(err))
    }
  })().catch(() => { /* already logged */ })

  const total = getDistributionListContacts().length
  return c.json({ message: `Intégration de ${total} listes de diffusion lancée pour ${gohUpn}`, total }, 202)
})

// ── Pousser les listes de diffusion sur TOUS les comptes migrés (masse) ────────
onelaContactsRouter.post('/distribution-lists/push-all', requirePermission('migration:write'), async (c) => {
  const db = getDb()
  const rows = await db
    .select({ gohUpn: migrations.gohUpn })
    .from(migrations)
    .where(isNotNull(migrations.gohUpn))

  const upns = [...new Set(rows.map((r) => r.gohUpn).filter((u): u is string => !!u))]
  if (upns.length === 0) {
    return c.json({ error: 'Aucun compte Google associé' }, 400)
  }

  ;(async () => {
    let totalCreated = 0
    let accountsTouched = 0
    let accountsErrored = 0
    for (const upn of upns) {
      try {
        const r = await pushDistributionListsToUser(upn)
        totalCreated += r.created
        accountsTouched++
      } catch (err) {
        accountsErrored++
        console.error(`[onela-contacts] push-all LD ${upn} échoué:`, err instanceof Error ? err.message : String(err))
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    console.log(`[onela-contacts] push-all LD terminé : ${totalCreated} contacts créés sur ${accountsTouched}/${upns.length} comptes (${accountsErrored} en erreur)`)
  })().catch(() => { /* already logged */ })

  return c.json({ message: `Intégration des listes de diffusion lancée sur ${upns.length} compte(s) — traitement en arrière-plan.`, accounts: upns.length }, 202)
})

// ── Retirer les contacts ONELA d'un user (undo du push) ───────────────────────
// ⚠️ Irréversible côté Google. Supprime les contacts du groupe "ONELA" + le libellé.
onelaContactsRouter.delete('/push/:migrationId', requirePermission('migration:write'), async (c) => {
  const db = getDb()
  const [mig] = await db.select().from(migrations).where(eq(migrations.id, c.req.param('migrationId')))
  if (!mig) return c.json({ error: 'Migration introuvable' }, 404)
  if (!mig.gohUpn) return c.json({ error: 'Pas de compte Google associé' }, 400)
  const gohUpn = mig.gohUpn

  // Synchrone (un seul compte) pour renvoyer le bilan exact à l'UI.
  try {
    const directoryEmails = await loadDirectoryEmails(db)
    const result = await removeContactsFromUser(gohUpn, directoryEmails)
    const msg = result.matched === 0 && !result.groupDeleted
      ? `Aucun contact ONELA trouvé chez ${gohUpn} — rien à retirer.`
      : `${result.deleted} contact(s) ONELA retiré(s) chez ${gohUpn}` +
        (result.errors ? `, ${result.errors} en erreur` : '') +
        (result.groupDeleted ? ' · libellé « ONELA » supprimé.' : '')
    return c.json({ message: msg, ...result })
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err)
    console.error(`[onela-contacts] remove ${gohUpn} échoué:`, m)
    return c.json({ error: `Suppression échouée : ${m}` }, 500)
  }
})

// ── Retirer les contacts ONELA sur TOUS les comptes migrés (masse) ────────────
// ⚠️ Irréversible côté Google. Traité en arrière-plan, séquentiellement.
onelaContactsRouter.post('/remove-all', requirePermission('migration:write'), async (c) => {
  const db = getDb()
  const rows = await db
    .select({ gohUpn: migrations.gohUpn })
    .from(migrations)
    .where(isNotNull(migrations.gohUpn))

  const upns = [...new Set(rows.map((r) => r.gohUpn).filter((u): u is string => !!u))]
  if (upns.length === 0) {
    return c.json({ error: 'Aucun compte Google associé à retirer' }, 400)
  }

  const directoryEmails = await loadDirectoryEmails(db)

  // Background séquentiel : éviter de saturer People API sur des centaines de comptes.
  ;(async () => {
    let totalDeleted = 0
    let accountsTouched = 0
    let accountsErrored = 0
    for (const upn of upns) {
      try {
        const r = await removeContactsFromUser(upn, directoryEmails)
        if (r.matched > 0 || r.groupDeleted) accountsTouched++
        totalDeleted += r.deleted
      } catch (err) {
        accountsErrored++
        console.error(`[onela-contacts] remove-all ${upn} échoué:`, err instanceof Error ? err.message : String(err))
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    console.log(`[onela-contacts] remove-all terminé : ${totalDeleted} contacts retirés sur ${accountsTouched}/${upns.length} comptes (${accountsErrored} en erreur)`)
  })().catch(() => { /* already logged */ })

  return c.json({ message: `Retrait des contacts ONELA lancé sur ${upns.length} compte(s) — traitement en arrière-plan.`, accounts: upns.length }, 202)
})
