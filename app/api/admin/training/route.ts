import { adminGate } from '@/lib/admin-auth'
import { loadResults } from '@/lib/evaluate'
import { kvConfigured } from '@/lib/kv'
import { currentSite } from '@/lib/site'
import { applyTrainingAction, canSave, loadTraining, TrainingError } from '@/lib/training'

export const dynamic = 'force-dynamic'
const noStore = { 'cache-control': 'no-store' }

/**
 * The site's training data (private: "Authorization: Bearer <ADMIN_TOKEN>").
 *   GET  -> the site, its entries (published + drafts), tests, last test results and recent changes
 *   POST -> one change: { action, rev, ... } (see applyTrainingAction in lib/training.ts)
 */
export async function GET(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  const site = currentSite()
  try {
    const [doc, results] = await Promise.all([loadTraining(true), loadResults()])
    return Response.json({ site: { id: site.id, url: site.siteUrl, name: site.businessName, leadMode: site.leadMode }, storage: kvConfigured() ? 'redis' : 'memory', canSave: canSave(), doc, results }, { headers: noStore })
  } catch (e) { return fail(e) }
}

export async function POST(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  if (Number(req.headers.get('content-length') ?? 0) > 4_400_000) return Response.json({ error: 'Too large to send in one go (the limit is about 4 MB of text). Split it into smaller entries.' }, { status: 413 })
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return Response.json({ error: 'Invalid request.' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Invalid request.' }, { status: 400 })
  try { return Response.json({ doc: await applyTrainingAction(body) }, { headers: noStore }) } catch (e) { return fail(e) }
}

function fail(e: unknown) {
  if (e instanceof TrainingError) return Response.json({ error: e.message }, { status: e.status, headers: noStore })
  console.error('[admin] training:', e)
  return Response.json({ error: 'Something went wrong.' }, { status: 500, headers: noStore })
}
