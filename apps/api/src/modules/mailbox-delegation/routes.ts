// Délégation des boîtes mails (Gmail).
//
// Outil autonome (hors offboarding) : choisir une boîte dans l'annuaire Google,
// voir ses délégations en place (relues EN DIRECT dans Gmail), en ajouter ou en
// retirer. Chaque action est tracée dans `mailbox_delegation_actions`.
//
// Contraintes Gmail rappelées à l'utilisateur :
//   - l'API exige l'adresse PRIMAIRE du délégué → on résout les alias ;
//   - une boîte dont le propriétaire est suspendu ne peut pas être déléguée ;
//   - une boîte non provisionnée (pas de licence) n'a pas de délégation.

import { Hono } from 'hono'
import { asc, desc, eq } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { authMiddleware } from '../../middleware/auth'
import { loadUserRole, requirePermission } from '../../middleware/rbac'
import type { RbacVariables } from '../../middleware/rbac'
import { getDb } from '../../db/index'
import { mapLimit } from '../../lib/mapLimit'
import { mailboxDelegationActions } from './schema'
import {
  getGoogleUser,
  searchGoogleUsers,
  listGmailDelegates,
  ensureGmailDelegate,
  removeGmailDelegate,
  type GoogleUser,
} from '../../integrations/google/users'
import type {
  MailboxDelegationActionType,
  MailboxDelegationGoogleUser,
  MailboxDelegationSearchResponse,
  MailboxDelegationDetail,
  AddMailboxDelegateRequest,
  AddMailboxDelegateResponse,
  MailboxDelegationsResponse,
  MailboxDelegationHistoryResponse,
} from '@dsi-app/shared'

export const mailboxDelegationRouter = new Hono<{ Variables: RbacVariables }>()

mailboxDelegationRouter.use('*', authMiddleware, loadUserRole)

/** Appels Gmail / annuaire lancés en parallèle au plus (évite les 429). */
const CONCURRENCY = 5

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function toUser(u: GoogleUser): MailboxDelegationGoogleUser {
  return {
    id: u.id,
    primaryEmail: u.primaryEmail,
    displayName: u.displayName,
    suspended: u.suspended,
    orgUnitPath: u.orgUnitPath,
    aliases: u.aliases,
  }
}

async function logAction(params: {
  mailboxEmail: string
  mailboxDisplayName: string | null
  action: MailboxDelegationActionType
  delegateEmail: string
  status: 'success' | 'error'
  errorDetails?: string | null
  initiatedBy: string
}): Promise<void> {
  try {
    await getDb()
      .insert(mailboxDelegationActions)
      .values({ id: randomUUID(), ...params, errorDetails: params.errorDetails ?? null })
  } catch (err) {
    // Le journal ne doit jamais faire échouer l'action elle-même
    console.error('[mailbox-delegation] écriture du journal échouée:', errMsg(err))
  }
}

/** Charge le compte Google ciblé ou renvoie un message d'erreur exploitable. */
async function loadMailbox(email: string | undefined): Promise<GoogleUser | string> {
  if (!email?.trim()) return 'Adresse de la boîte manquante'
  const user = await getGoogleUser(email.trim())
  if (!user) return `Aucun compte Google trouvé pour ${email}`
  return user
}

// ── Recherche (annuaire Google) ──────────────────────────────────────────────
mailboxDelegationRouter.get('/search', requirePermission('mailbox-delegation:read'), async (c) => {
  const q = c.req.query('q')?.trim()
  if (!q || q.length < 2) return c.json<MailboxDelegationSearchResponse>({ users: [] })
  try {
    const users = await searchGoogleUsers(q)
    return c.json<MailboxDelegationSearchResponse>({ users: users.map(toUser) })
  } catch (err) {
    console.error('[mailbox-delegation/search] Google error:', errMsg(err))
    return c.json({ error: 'Google error', message: errMsg(err) }, 502)
  }
})

// ── Détail d'une boîte : délégations en place ───────────────────────────────
mailboxDelegationRouter.get('/mailbox', requirePermission('mailbox-delegation:read'), async (c) => {
  let target: GoogleUser | string
  try {
    target = await loadMailbox(c.req.query('email'))
  } catch (err) {
    return c.json({ error: 'Google error', message: errMsg(err) }, 502)
  }
  if (typeof target === 'string') return c.json({ error: 'Not Found', message: target }, 404)

  let delegates: MailboxDelegationDetail['delegates'] = []
  let delegatesError: string | null = null
  if (!target.isMailboxSetup) {
    delegatesError = 'Boîte Gmail non provisionnée (pas de licence ?) : délégation impossible'
  } else {
    try {
      const live = await listGmailDelegates(target.primaryEmail)
      // Nom affiché de chaque délégué, au mieux (une erreur d'annuaire n'empêche pas l'affichage)
      delegates = await mapLimit(live, CONCURRENCY, async (d) => {
        let displayName: string | null = null
        try {
          displayName = (await getGoogleUser(d.delegateEmail))?.displayName ?? null
        } catch {
          /* nom facultatif */
        }
        return { delegateEmail: d.delegateEmail, displayName, verificationStatus: d.verificationStatus ?? null }
      })
    } catch (err) {
      delegatesError = errMsg(err)
    }
  }

  return c.json<MailboxDelegationDetail>({
    mailbox: { ...toUser(target), isMailboxSetup: target.isMailboxSetup },
    delegates,
    delegatesError,
  })
})

// ── Ajout d'une délégation ───────────────────────────────────────────────────
mailboxDelegationRouter.post('/delegates', requirePermission('mailbox-delegation:write'), async (c) => {
  const initiatedBy = c.get('dbUser').email
  const body = await c.req.json<AddMailboxDelegateRequest>()
  if (!body.delegateEmail?.trim()) {
    return c.json({ error: 'Bad Request', message: 'Délégué manquant' }, 400)
  }

  let target: GoogleUser | string
  try {
    target = await loadMailbox(body.email)
  } catch (err) {
    return c.json({ error: 'Google error', message: errMsg(err) }, 502)
  }
  if (typeof target === 'string') return c.json({ error: 'Not Found', message: target }, 404)

  let delegateEmail = body.delegateEmail.trim()
  try {
    // L'API Gmail exige l'adresse primaire du délégué : on résout un éventuel alias
    const delegate = await getGoogleUser(delegateEmail)
    if (!delegate) throw new Error(`Aucun compte Google trouvé pour ${delegateEmail}`)
    delegateEmail = delegate.primaryEmail
    if (delegate.suspended) throw new Error(`Le compte ${delegateEmail} est suspendu`)
    if (delegateEmail.toLowerCase() === target.primaryEmail.toLowerCase()) {
      throw new Error('Le délégué doit être un autre utilisateur que le titulaire de la boîte')
    }
    if (target.suspended) {
      throw new Error(
        `Le compte ${target.primaryEmail} est suspendu : Gmail n’autorise pas la délégation d’une boîte suspendue.`,
      )
    }
    if (!target.isMailboxSetup) {
      throw new Error(`La boîte Gmail de ${target.primaryEmail} n’est pas provisionnée (pas de licence ?)`)
    }

    const res = await ensureGmailDelegate(target.primaryEmail, delegateEmail)
    await logAction({
      mailboxEmail: target.primaryEmail,
      mailboxDisplayName: target.displayName,
      action: 'add_delegate',
      delegateEmail,
      status: 'success',
      initiatedBy,
    })
    console.log(`[mailbox-delegation] ${delegateEmail} délégué sur ${target.primaryEmail} par ${initiatedBy}`)
    return c.json<AddMailboxDelegateResponse>({
      delegateEmail,
      created: res.created,
      verificationStatus: res.verificationStatus ?? null,
    })
  } catch (err) {
    await logAction({
      mailboxEmail: target.primaryEmail,
      mailboxDisplayName: target.displayName,
      action: 'add_delegate',
      delegateEmail,
      status: 'error',
      errorDetails: errMsg(err),
      initiatedBy,
    })
    return c.json({ error: 'Delegation failed', message: errMsg(err) }, 502)
  }
})

// ── Retrait d'une délégation ─────────────────────────────────────────────────
mailboxDelegationRouter.delete('/delegates', requirePermission('mailbox-delegation:write'), async (c) => {
  const initiatedBy = c.get('dbUser').email
  const email = c.req.query('email')?.trim()
  const delegateEmail = c.req.query('delegate')?.trim()
  if (!email || !delegateEmail) {
    return c.json({ error: 'Bad Request', message: 'Paramètres email et delegate requis' }, 400)
  }
  try {
    await removeGmailDelegate(email, delegateEmail)
    await logAction({
      mailboxEmail: email,
      mailboxDisplayName: null,
      action: 'remove_delegate',
      delegateEmail,
      status: 'success',
      initiatedBy,
    })
    return c.json({ removed: delegateEmail })
  } catch (err) {
    await logAction({
      mailboxEmail: email,
      mailboxDisplayName: null,
      action: 'remove_delegate',
      delegateEmail,
      status: 'error',
      errorDetails: errMsg(err),
      initiatedBy,
    })
    return c.json({ error: 'Removal failed', message: errMsg(err) }, 502)
  }
})

// ── Boîtes déléguées depuis le module ────────────────────────────────────────
// Boîtes concernées = celles où le journal montre au moins une délégation
// ajoutée. L'état est relu en direct dans Gmail (une délégation a pu être
// retirée en console) ; si la lecture échoue, on retombe sur le journal.
mailboxDelegationRouter.get('/delegations', requirePermission('mailbox-delegation:read'), async (c) => {
  const rows = await getDb()
    .select()
    .from(mailboxDelegationActions)
    .where(eq(mailboxDelegationActions.status, 'success'))
    .orderBy(asc(mailboxDelegationActions.createdAt))

  // Dernière action par couple (boîte, délégué) → état selon le journal
  const mailboxes = new Map<string, { displayName: string | null; journal: Map<string, boolean> }>()
  for (const r of rows) {
    const key = r.mailboxEmail.toLowerCase()
    const mb = mailboxes.get(key) ?? { displayName: null, journal: new Map<string, boolean>() }
    if (r.mailboxDisplayName) mb.displayName = r.mailboxDisplayName
    mb.journal.set(r.delegateEmail.toLowerCase(), r.action === 'add_delegate')
    mailboxes.set(key, mb)
  }

  const result: MailboxDelegationsResponse['mailboxes'] = await mapLimit(
    [...mailboxes.entries()],
    CONCURRENCY,
    async ([email, mb]) => {
      try {
        const live = await listGmailDelegates(email)
        return {
          email,
          displayName: mb.displayName,
          delegates: live.map((d) => ({ delegateEmail: d.delegateEmail, verificationStatus: d.verificationStatus ?? null })),
          error: null,
        }
      } catch (err) {
        return {
          email,
          displayName: mb.displayName,
          delegates: [...mb.journal.entries()]
            .filter(([, active]) => active)
            .map(([delegateEmail]) => ({ delegateEmail, verificationStatus: null })),
          error: `Lecture Gmail impossible, état issu du journal : ${errMsg(err)}`,
        }
      }
    },
  )

  return c.json<MailboxDelegationsResponse>({
    mailboxes: result.filter((m) => m.delegates.length > 0 || m.error),
  })
})

// ── Journal (toutes boîtes, ou une seule avec ?email=) ──────────────────────
mailboxDelegationRouter.get('/history', requirePermission('mailbox-delegation:read'), async (c) => {
  const email = c.req.query('email')?.trim()
  const rows = await getDb()
    .select()
    .from(mailboxDelegationActions)
    .where(email ? eq(mailboxDelegationActions.mailboxEmail, email) : undefined)
    .orderBy(desc(mailboxDelegationActions.createdAt))
    .limit(100)
  return c.json<MailboxDelegationHistoryResponse>({
    actions: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  })
})
