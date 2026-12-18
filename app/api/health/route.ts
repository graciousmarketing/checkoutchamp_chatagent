import { keyInfo } from '@/lib/widget-key'
import { adminAuthorized } from '@/lib/admin-auth'
import { serverSttReady, serverVoiceReady, settings } from '@/lib/config'
import { savedCrawl } from '@/lib/crawler'
import { kvConfigured } from '@/lib/kv'
import { SiteConfigError } from '@/lib/site'
import { canSave, loadTraining } from '@/lib/training'

export const dynamic = 'force-dynamic'

/**
 * Setup check: GET /api/health with header "Authorization: Bearer <ADMIN_TOKEN>".
 * Reports what is configured and working for THIS deployment's site. Never returns secrets.
 * Without ADMIN_TOKEN set, the route does not exist (404).
 */
export async function GET(req: Request) {
  if (!adminAuthorized(req)) return new Response('Not found', { status: 404 })
  let s: ReturnType<typeof settings>
  try { s = settings() } catch (e) {
    if (e instanceof SiteConfigError) return Response.json({ site: null, error: e.message }, { status: 503 })
    throw e
  }
  const env = (k: string) => !!(process.env[k] ?? '').trim()
  const out: Record<string, unknown> = {
    site: { id: s.site.id, url: s.site.siteUrl, leadMode: s.leadMode },
    widgetKey: await (async () => { const k = await keyInfo(); return { set: /^pk_[A-Za-z0-9_-]{10,40}$/.test(k.key), source: k.source } })(),
    anthropicKey: env('ANTHROPIC_API_KEY'),
    model: s.llmModel,
    voice: {
      provider: s.voiceProvider, premiumReady: serverVoiceReady(), serverListening: serverSttReady(),
      ...(s.voiceProvider === 'azure'
        ? { azureKey: env('AZURE_SPEECH_KEY'), azureRegion: s.azureRegion || null, azureVoice: s.azureVoice }
        : { elevenlabsKey: env('ELEVENLABS_API_KEY'), voiceId: !!s.ttsVoice }),
    },
    signingSecret: (process.env.WIDGET_SIGNING_SECRET ?? '').length >= 32,
    allowedDomains: s.allowedDomains,
    leads: { mode: s.leadMode, webhook: env('LEAD_WEBHOOK_URL'), email: env('RESEND_API_KEY') && env('LEAD_EMAIL_TO') && env('LEAD_EMAIL_FROM') },
    storage: { redis: kvConfigured(), trainingCanBeSaved: canSave() },
  }
  try {
    const doc = await loadTraining()
    out.training = { entries: doc.entries.length, published: doc.entries.filter((e) => e.live).length, drafts: doc.entries.filter((e) => e.draft).length, tests: doc.tests.length, updatedAt: doc.updatedAt }
  } catch (e) { out.training = { error: (e as Error).message } }
  const c = await savedCrawl()
  out.website = c ? { readAt: c.builtAt, pages: c.pages.length, chars: c.text.length, notes: c.notes.length } : 'not read yet'
  return Response.json(out, { headers: { 'Cache-Control': 'no-store' } })
}
