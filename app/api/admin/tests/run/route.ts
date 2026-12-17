import { adminGate } from '@/lib/admin-auth'
import { ProviderError } from '@/lib/errors'
import { runTest } from '@/lib/evaluate'
import { MissingKeyError } from '@/lib/pipeline'
import { loadTraining } from '@/lib/training'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Runs ONE test (so every call stays well inside the 60-second limit): { id, mode: "draft" | "live" } -> the result. */
export async function POST(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  let body: { id?: unknown; mode?: unknown }
  try { body = await req.json() } catch { return Response.json({ error: 'Invalid request.' }, { status: 400 }) }
  const test = (await loadTraining(true)).tests.find((t) => t.id === body.id)
  if (!test) return Response.json({ error: 'That test no longer exists.' }, { status: 404 })
  try {
    return Response.json(await runTest(test, body.mode === 'live' ? 'live' : 'draft'), { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof MissingKeyError) return Response.json({ error: 'ANTHROPIC_API_KEY is not set for this deployment.' }, { status: 503 })
    if (e instanceof ProviderError) return Response.json({ error: `The model had trouble responding (${e.status}). Try again.` }, { status: 502 })
    console.error('[admin] test run:', e)
    return Response.json({ error: 'Something went wrong.' }, { status: 500 })
  }
}
