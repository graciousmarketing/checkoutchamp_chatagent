import { adminGate } from '@/lib/admin-auth'
import { containsContactHandoff } from '@/lib/contact-handoff'
import { ProviderError } from '@/lib/errors'
import { agentKnowledge } from '@/lib/knowledge'
import { MissingKeyError, runTurn } from '@/lib/pipeline'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Test chat for the admin page: { message, history, mode: "draft" | "live" } -> { reply, handoff }. Uses drafts when mode is "draft". */
export async function POST(req: Request) {
  const denied = await adminGate(req); if (denied) return denied
  let body: { message?: unknown; history?: unknown; mode?: unknown }
  try { body = await req.json() } catch { return Response.json({ error: 'Invalid request.' }, { status: 400 }) }
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : ''
  if (!message) return Response.json({ error: 'Type a message.' }, { status: 400 })
  const mode = body.mode === 'live' ? 'live' : 'draft'
  try {
    const r = await runTurn({ text: message, history: body.history, mode: 'text', speak: false }, await agentKnowledge(mode))
    return Response.json({ reply: r.reply, handoff: containsContactHandoff(r.reply), mode }, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof MissingKeyError) return Response.json({ error: 'ANTHROPIC_API_KEY is not set for this deployment.' }, { status: 503 })
    if (e instanceof ProviderError) return Response.json({ error: `The model had trouble responding (${e.status}). Try again.` }, { status: 502 })
    console.error('[admin] chat:', e)
    return Response.json({ error: 'Something went wrong.' }, { status: 500 })
  }
}
