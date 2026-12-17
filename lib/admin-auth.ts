import { timingSafeEqual } from 'node:crypto'
import { rateLimited } from './guard'
import { currentSite, SiteConfigError } from './site'

const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }

/** "Authorization: Bearer <ADMIN_TOKEN>" (24+ chars). Vercel Cron may also use CRON_SECRET when `allowCron` is set. */
export function adminAuthorized(req: Request, allowCron = false): boolean {
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!got) return false
  const admin = (process.env.ADMIN_TOKEN ?? '').trim()
  if (admin.length >= 24 && same(got, admin)) return true
  const cron = (process.env.CRON_SECRET ?? '').trim()
  return allowCron && cron.length >= 16 && same(got, cron)
}

/**
 * For admin routes: null when the request may go ahead, otherwise the response to send.
 * Unauthorised requests get a plain 404, so the admin API does not reveal that it exists.
 */
export async function adminGate(req: Request, allowCron = false): Promise<Response | null> {
  if (rateLimited(req, 'admin', 90)) return Response.json({ error: 'Too many requests. Wait a minute.' }, { status: 429 })
  if (!adminAuthorized(req, allowCron)) return new Response('Not found', { status: 404 })
  try { currentSite() } catch (e) { if (e instanceof SiteConfigError) return Response.json({ error: e.message }, { status: 503 }); throw e }
  return null
}
