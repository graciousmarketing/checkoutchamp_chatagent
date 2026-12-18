import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installFetchMock, baseEnv, calls, state, CC, lastLlmBodies, kv } from './helpers'
import { POST as turn } from '@/app/api/widget/[key]/turn/route'
import { GET as config } from '@/app/api/widget/[key]/config/route'
import { POST as speak } from '@/app/api/widget/[key]/speak/route'
import { GET as health } from '@/app/api/health/route'
import { _resetRateLimits as _resetLimits } from '@/lib/guard'
import { _resetCrawl } from '@/lib/crawler'
import { _resetTraining } from '@/lib/training'
import { filterResult, tintFilter } from '@/lib/css-tint'
import { _resetVoice } from '@/lib/voice'

const KEY = 'pk_gracious_test_1234'
const ORIGIN = `https://${CC}`
const ctx = { params: Promise.resolve({ key: KEY }) }
beforeEach(() => { baseEnv(); installFetchMock(); kv.clear(); state.reply = ''; _resetLimits(); _resetCrawl(); _resetTraining(); _resetVoice() })

function req(fields: Record<string, string>, stream = true, origin = ORIGIN) {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  return new Request(`https://assistant.vercel.app/api/widget/${KEY}/turn${stream ? '?stream=1' : ''}`, { method: 'POST', body: fd, headers: { origin, 'x-real-ip': '9.9.9.9' } })
}
async function events(res: Response) { return (await res.text()).trim().split('\n').map((l) => JSON.parse(l)) }

test("chat: streamed answer; the system prompt is this site's, with its seeded FAQs and the lead rules", async () => {
  const res = await turn(req({ text: 'What do you build?', mode: 'text', speak: '0', history: '[]' }), ctx)
  assert.equal(res.status, 200)
  const done = (await events(res)).find((e) => e.t === 'done')
  assert.equal(done.reply, 'We build checkout pages and one-click upsells. Would you like to know more?')
  const body = lastLlmBodies[0] as { system: Array<{ text: string }>; tools?: unknown }
  assert.match(body.system[1].text, /assistant on the website https:\/\/checkoutchamp\.graciousmarketing\.com/)
  assert.match(body.system[1].text, /Instructions from the team[\s\S]*Pricing questions/)
  assert.match(body.system[1].text, /Lead capture/)
  assert.match(body.system[0].text, /FREQUENTLY ASKED QUESTIONS[\s\S]*\(929\) 294-6691/)
  assert.ok(!/Today is/.test(body.system[0].text), 'the cached reference block holds nothing that changes daily')
  assert.deepEqual((body.system[0] as { cache_control?: unknown }).cache_control, { type: 'ephemeral' }, 'the reference is cached')
  assert.equal(body.tools, undefined, 'no order tools on a service site')
})

test('FREE voice (default): no voice API is called, every sentence goes to the browser voice at once', async () => {
  const t0 = Date.now()
  const ev = await events(await turn(req({ text: 'tell me about upsells', mode: 'voice', speak: '1', history: '[]' }), ctx))
  const sentences = ev.filter((e) => e.t === 'sentence')
  assert.ok(sentences.length >= 2)
  assert.ok(sentences.every((x) => x.audio === null && x.mime === null), 'no server audio')
  const done = ev.find((e) => e.t === 'done')
  assert.equal(done.voice, 'browser'); assert.equal(done.voiceNote, '')
  assert.equal(calls.filter((c) => c.url.includes('elevenlabs')).length, 0)
  assert.ok(Date.now() - t0 < 1000)
})

test('FREE voice: config tells the widget (voice on, browser voice, no server STT); /speak answers at once without ElevenLabs', async () => {
  const c = await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: ORIGIN } }), ctx)
  const cfg = await c.json()
  assert.equal(cfg.voiceEnabled, true); assert.equal(cfg.serverVoice, false); assert.equal(cfg.serverStt, false)
  const sp = await speak(new Request(`https://assistant.vercel.app/api/widget/${KEY}/speak`, { method: 'POST', body: JSON.stringify({ phrase: 'greeting' }), headers: { origin: ORIGIN, 'content-type': 'application/json' } }), ctx)
  assert.equal(sp.status, 503)
  assert.equal(calls.filter((x) => x.url.includes('elevenlabs')).length, 0)
})

test('FREE voice: recorded audio (browser without speech recognition) gets a clear "please type" answer', async () => {
  const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(3000)], { type: 'audio/webm' }), 'a.webm'); fd.append('mode', 'voice')
  const res = await turn(new Request(`https://assistant.vercel.app/api/widget/${KEY}/turn`, { method: 'POST', body: fd, headers: { origin: ORIGIN } }), ctx)
  assert.equal(res.status, 422)
  const body = await res.json()
  assert.equal(body.code, 'stt_unavailable'); assert.match(body.error, /type your question/)
})

test('PREMIUM voice (VOICE_PROVIDER=elevenlabs): audio per sentence', async () => {
  process.env.VOICE_PROVIDER = 'elevenlabs'
  try {
    const ev = await events(await turn(req({ text: 'tell me about upsells', mode: 'voice', speak: '1', history: '[]' }), ctx))
    const sentences = ev.filter((e) => e.t === 'sentence')
    assert.ok(sentences.every((x) => x.mime === 'audio/mpeg' && x.audio))
    assert.equal(ev.find((e) => e.t === 'done').voice, 'server')
  } finally { delete process.env.VOICE_PROVIDER }
})

test('PREMIUM voice hanging: gives up after TTS_TIMEOUT_MS once, then the rest of the reply goes straight to the browser voice', async () => {
  Object.assign(process.env, { VOICE_PROVIDER: 'elevenlabs', TTS_TIMEOUT_MS: '1500' })
  state.elevenHang = true
  const keepAlive = setInterval(() => {}, 100) // a real server keeps running; a bare test process would otherwise exit mid-wait
  try {
    const t0 = Date.now()
    const ev = await events(await turn(req({ text: 'tell me about upsells', mode: 'voice', speak: '1', history: '[]' }), ctx))
    const took = Date.now() - t0
    const sentences = ev.filter((e) => e.t === 'sentence')
    assert.ok(sentences.length >= 2)
    assert.ok(sentences.every((x) => x.audio === null), 'browser voice for every sentence')
    assert.equal(ev.find((e) => e.t === 'done').voice, 'browser')
    assert.ok(took < 2500, `whole reply waited only one timeout (${took} ms), not one per sentence`)
  } finally { clearInterval(keepAlive); state.elevenHang = false; delete process.env.VOICE_PROVIDER; delete process.env.TTS_TIMEOUT_MS }
})

const AZURE = { VOICE_PROVIDER: 'azure', AZURE_SPEECH_KEY: 'az_test_key', AZURE_SPEECH_REGION: 'eastus', AZURE_VOICE: 'en-US-AvaMultilingualNeural' }
function withEnv(extra: Record<string, string>) { Object.assign(process.env, extra); return () => { for (const k of Object.keys(extra)) delete process.env[k] } }

test('AZURE voice (VOICE_PROVIDER=azure): mp3 per sentence from Azure, no ElevenLabs, browser keeps listening', async () => {
  const restore = withEnv(AZURE)
  try {
    const ev = await events(await turn(req({ text: 'tell me about upsells <b>&</b>', mode: 'voice', speak: '1', history: '[]' }), ctx))
    const sentences = ev.filter((e) => e.t === 'sentence')
    assert.ok(sentences.length >= 2)
    assert.ok(sentences.every((x) => x.mime === 'audio/mpeg' && x.audio))
    assert.equal(ev.find((e) => e.t === 'done').voice, 'server')
    const az = calls.filter((c) => c.url === 'https://eastus.tts.speech.microsoft.com/cognitiveservices/v1')
    assert.equal(az.length, sentences.length)
    const ssml = String(az[0].init.body)
    assert.match(ssml, /^<speak version="1\.0" xmlns="http:\/\/www\.w3\.org\/2001\/10\/synthesis" xml:lang="en-US"><voice name="en-US-AvaMultilingualNeural">/)
    assert.ok(!ssml.includes('az_test_key'))
    assert.equal(calls.filter((c) => c.url.includes('elevenlabs')).length, 0)
    const c = await (await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: ORIGIN } }), ctx)).json()
    assert.equal(c.serverVoice, true); assert.equal(c.serverStt, false)
  } finally { restore() }
})

test('AZURE voice: text is XML-escaped so a reply cannot inject SSML', async () => {
  const { synthesizeAzure } = await import('@/lib/voice')
  await synthesizeAzure({ region: 'eastus', voice: 'en-US-AvaMultilingualNeural', text: 'Tom & Jerry <break time="9s"/> "quoted"', apiKey: 'az_test_key' })
  const body = String(calls[calls.length - 1].init.body)
  assert.match(body, /Tom &amp; Jerry &lt;break time=&quot;9s&quot;\/&gt; &quot;quoted&quot;/)
  await assert.rejects(synthesizeAzure({ region: 'eastus', voice: 'x"/><evil', text: 'hi', apiKey: 'az_test_key' }), /valid Azure voice/)
  await assert.rejects(synthesizeAzure({ region: 'evil.com/x', voice: 'en-US-AvaMultilingualNeural', text: 'hi', apiKey: 'az_test_key' }), /valid Azure region/)
})

test('AZURE voice: /speak returns the greeting as mp3; recorded audio still gets "please type" (no server STT)', async () => {
  const restore = withEnv(AZURE)
  try {
    const sp = await speak(new Request(`https://assistant.vercel.app/api/widget/${KEY}/speak`, { method: 'POST', body: JSON.stringify({ phrase: 'greeting' }), headers: { origin: ORIGIN, 'content-type': 'application/json' } }), ctx)
    assert.equal(sp.status, 200); assert.equal(sp.headers.get('content-type'), 'audio/mpeg')
    const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(3000)], { type: 'audio/webm' }), 'a.webm'); fd.append('mode', 'voice')
    const res = await turn(new Request(`https://assistant.vercel.app/api/widget/${KEY}/turn`, { method: 'POST', body: fd, headers: { origin: ORIGIN } }), ctx)
    assert.equal(res.status, 422)
  } finally { restore() }
})

test('AZURE voice with a wrong key: reply still arrives, every sentence falls back to the browser voice', async () => {
  const restore = withEnv({ ...AZURE, AZURE_SPEECH_KEY: 'wrong' })
  try {
    const ev = await events(await turn(req({ text: 'tell me about upsells', mode: 'voice', speak: '1', history: '[]' }), ctx))
    assert.ok(ev.filter((e) => e.t === 'sentence').every((x) => x.audio === null))
    const done = ev.find((e) => e.t === 'done')
    assert.equal(done.voice, 'browser'); assert.equal(done.voiceNote, 'tts_401'); assert.match(done.reply, /upsells/)
  } finally { restore() }
})

test('AZURE voice half-configured (no region): treated as the free browser voice', async () => {
  const restore = withEnv({ ...AZURE, AZURE_SPEECH_REGION: '' })
  try {
    const c = await (await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: ORIGIN } }), ctx)).json()
    assert.equal(c.serverVoice, false)
  } finally { restore() }
})

test('non-streaming path answers too', async () => {
  const res = await turn(req({ text: 'What do you build?', mode: 'text', speak: '0' }, false), ctx)
  assert.equal(res.status, 200)
  assert.match(decodeURIComponent(res.headers.get('X-Reply')!), /one-click upsells/)
})

test('asking for a person shows the contact form (contact token issued)', async () => {
  const ev = await events(await turn(req({ text: 'I want to speak to a person please', mode: 'text', speak: '0' }), ctx))
  const done = ev.find((e) => e.t === 'done')
  assert.equal(done.contact, true)
  assert.match(done.reply, /our team will follow up/)
  assert.match(done.contactToken, /^\d+\.[0-9a-f]{64}$/)
})

test("other websites are refused; the config carries the shared Gracious Marketing brand and this site's copy; keys never appear", async () => {
  assert.equal((await turn(req({ text: 'hi' }, true, 'https://evil.example'), ctx)).status, 403)
  const c = await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: ORIGIN } }), ctx)
  const body = await c.text()
  const cfg = JSON.parse(body)
  assert.equal(cfg.title, 'Gracious Marketing'); assert.equal(cfg.subtitle, 'Checkout Champ developer')
  assert.equal(cfg.poweredByName, 'Gracious Marketing'); assert.equal(cfg.poweredByUrl, ORIGIN)
  assert.equal(cfg.font, 'Inter'); assert.equal(cfg.headingFont, 'Inter')
  assert.equal(cfg.topbarColor, '#111B27'); assert.equal(cfg.accent, '#F36B18'); assert.equal(cfg.userBubbleColor, '#F36B18'); assert.equal(cfg.closeButtonColor, '#F36B18')
  assert.equal(cfg.voiceStageColor, '#111B27'); assert.equal(cfg.voiceStageColor2, '#22374F'); assert.equal(cfg.voiceRingColor, '#F36B18'); assert.equal(cfg.voiceRingColor2, '#FFB15C')
  assert.equal(cfg.logoUrl, 'https://assistant.vercel.app/brand/gm-round.webp'); assert.equal(cfg.logoFallbackUrl, 'https://assistant.vercel.app/brand/gm-round.png'); assert.equal(cfg.iconUrls.visualizer, cfg.logoUrl)
  assert.equal(cfg.logoTint, ''); assert.equal(cfg.logoFilter, ''); assert.equal(cfg.launcherBg, '')
  assert.equal(cfg.voiceAnimation, 'volt'); assert.equal(cfg.voiceDiscColor, 'none')
  assert.ok(!/FED402|Playfair|Montserrat/i.test(body), 'nothing left from the original brand')
  for (const secret of ['sk-ant-test-key', 'el_test_key', 'az_test_key', 'x'.repeat(40)]) assert.ok(!body.includes(secret))
})

test('brand colours can still be overridden per deployment', async () => {
  process.env.WIDGET_ACCENT_COLOR = '#123456'
  try {
    const cfg = await (await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: ORIGIN } }), ctx)).json()
    assert.equal(cfg.accent, '#123456')
  } finally { delete process.env.WIDGET_ACCENT_COLOR }
})

test("/api/health: hidden without ADMIN_TOKEN, reports this site's setup with it", async () => {
  assert.equal((await health(new Request('https://a/api/health'))).status, 404)
  process.env.ADMIN_TOKEN = 'a'.repeat(32)
  assert.equal((await health(new Request('https://a/api/health', { headers: { authorization: 'Bearer wrong' } }))).status, 404)
  const r = await health(new Request('https://a/api/health', { headers: { authorization: 'Bearer ' + 'a'.repeat(32) } }))
  assert.equal(r.status, 200)
  const h = await r.json()
  assert.equal(h.site.id, 'checkoutchamp'); assert.deepEqual(h.allowedDomains, [CC]); assert.equal(h.training.tests, 6)
})

test('voice: a spoken email becomes a real address in the transcript', async () => {
  const ev = await events(await turn(req({ text: 'my email address is j a n e dot d o e at the rate example dot com', mode: 'voice', speak: '1', history: '[]' }), ctx))
  assert.equal(ev.find((e) => e.t === 'transcript').text, 'my email address is jane.doe@example.com')
})

test('logo tint filter reproduces the chosen colour, and refuses bad input', () => {
  for (const [hex, rgb] of [['#FED402', [254, 212, 2]], ['#3366CC', [51, 102, 204]], ['#000000', [0, 0, 0]]] as const) {
    const got = filterResult(tintFilter(hex))
    got.forEach((v, i) => assert.ok(Math.abs(v - rgb[i]) <= 4, `${hex}: ${got}`))
  }
  assert.equal(tintFilter('red; background:url(x)'), '')
  assert.match(tintFilter('#FED402'), /^[a-z0-9()%. -]+$/)
})
