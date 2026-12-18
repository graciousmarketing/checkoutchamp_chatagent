import { adminGate } from '@/lib/admin-auth'
import { PROFILE_LIMITS, profileInfo, saveProfile } from '@/lib/profile'
import { canSave, TrainingError } from '@/lib/training'

export const dynamic = 'force-dynamic'

/**
 * The assistant's name, company name and greeting (private: "Authorization: Bearer <ADMIN_TOKEN>").
 *   GET  /api/admin/profile                                  -> { profile, defaults, updatedAt, limits, canSave }
 *   POST /api/admin/profile {agentName, companyName, greeting} -> saved; an empty field goes back to the default
 */
export async function GET(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  return Response.json({ ...(await profileInfo()), limits: PROFILE_LIMITS, canSave: canSave() }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  if (Number(req.headers.get('content-length') ?? 0) > 64_000) return Response.json({ error: 'Too large.' }, { status: 413 })
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return Response.json({ error: 'Invalid JSON.' }, { status: 400 }) }
  try {
    await saveProfile(body)
    return Response.json({ ...(await profileInfo()), limits: PROFILE_LIMITS, canSave: canSave() }, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof TrainingError) return Response.json({ error: e.message }, { status: e.status })
    throw e
  }
}
