import { adminGate } from '@/lib/admin-auth'
import { settings } from '@/lib/config'
import { canSave, TrainingError } from '@/lib/training'
import { keyInfo, regenerateWidgetKey } from '@/lib/widget-key'

export const dynamic = 'force-dynamic'

/**
 * The embed script's key (private: "Authorization: Bearer <ADMIN_TOKEN>").
 *   GET  /api/admin/widget                                    -> current key, where it comes from, the old key's grace period
 *   POST /api/admin/widget {action:'regenerate', graceDays}   -> a new key; the old one keeps working for graceDays (0-30)
 */
export async function GET(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  return Response.json({ ...(await keyInfo()), canSave: canSave(), allowedDomains: settings().allowedDomains }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  let body: { action?: string; graceDays?: number }
  try { body = await req.json() } catch { return Response.json({ error: 'Invalid JSON.' }, { status: 400 }) }
  if (body.action !== 'regenerate') return Response.json({ error: 'Unknown action.' }, { status: 400 })
  try {
    return Response.json({ ...(await regenerateWidgetKey(body.graceDays ?? 7)), canSave: canSave(), allowedDomains: settings().allowedDomains }, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof TrainingError) return Response.json({ error: e.message }, { status: e.status })
    throw e
  }
}
