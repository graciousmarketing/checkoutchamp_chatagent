// Test helpers: fake websites for both sites, a fake Upstash Redis, and a fake Anthropic API (streaming + non-streaming).
export type Call = { url: string; init: RequestInit & { body?: unknown } }
export const calls: Call[] = []
export const lastLlmBodies: Array<Record<string, unknown>> = []
export const state = { elevenHang: false, reply: '' as string, kvDown: false, salesServicesExtra: '', salesServicesLastmod: '2026-01-01' }
export const kv = new Map<string, string>()

export const CC = 'checkoutchamp.graciousmarketing.com'
export const SALES = 'sales.graciousmarketing.com'
/** A fact that exists on only one site: used to prove neither agent ever sees the other site's content. */
export const CANARY = { checkoutchamp: 'CANARY-CC-7781', sales: 'CANARY-SALES-4410' }

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const sse = (events: unknown[]) => new Response(events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
const html = (body: string, title = 'Page') => `<!doctype html><html><head><title>${title}</title><meta name="description" content="${title} description"><style>.x{}</style></head><body>
<nav><a href="/">Home</a><a href="/services">Services</a><a href="/about">About</a><a href="/contact">Contact</a></nav>
<main>${body}</main><script>window.secret = "SCRIPT-TEXT"</script><footer><p>Gracious Marketing, New York</p></footer></body></html>`

const PAD = '<p>' + 'We help ecommerce brands grow with clear, reliable builds and honest advice. '.repeat(4) + '</p>'
/** Each site's pages. The checkoutchamp site has no sitemap (found by following links); the sales site has one. */
const SITE_PAGES: Record<string, Record<string, () => Response>> = {
  [CC]: {
    '/': () => page(html(`<h1>Checkout Champ Developer</h1><p>Call (929) 294-6691. ${CANARY.checkoutchamp}</p>${PAD}<a href="https://${SALES}/">Our other site</a><a href="/go-sales">Promo</a><a href="https://evil.example/x">x</a><a href="/services?utm_source=a#top">Services again</a>`, 'Checkout Champ Developer')),
    '/services': () => page(html(`<h2>Upsells &amp; order bumps</h2><ul><li>One-click upsells</li><li>Konnektive CRM sync</li></ul>${PAD}`, 'Services')),
    '/about': () => page(html(`<p>New York-based developer.</p>${PAD}`, 'About')),
    '/contact': () => page(html(`<p>Book a 15-minute call.</p>${PAD}`, 'Contact')),
    '/go-sales': () => page(html('<p>redirected</p>'), `https://${SALES}/`),   // redirects to the other site: must be skipped
  },
  [SALES]: {
    '/sitemap.xml': () => new Response(`<?xml version="1.0"?><urlset><url><loc>https://${SALES}/</loc></url><url><loc>https://${SALES}/services</loc><lastmod>${state.salesServicesLastmod}</lastmod></url><url><loc>https://${CC}/</loc></url><url><loc>https://evil.example/</loc></url><url><loc>https://${SALES}/logo.png</loc></url></urlset>`, { headers: { 'content-type': 'application/xml' } }),
    '/': () => page(html(`<h1>Turn More Traffic into Leads</h1><p>10+ Years Experience. 150+ Projects Delivered. ${CANARY.sales}</p>${PAD}`, 'Gracious Marketing')),
    '/services': () => page(html(`<h2>SEO</h2><p>Websites, funnels and automation.${state.salesServicesExtra}</p>${PAD}`, 'Services')),
  },
}
function page(body: string, finalUrl?: string) {
  const r = new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  if (finalUrl) Object.defineProperty(r, 'url', { value: finalUrl })
  return r
}
export const siteFetches = () => calls.filter((c) => /graciousmarketing\.com|evil\.example/.test(c.url)).map((c) => c.url)

/** Anthropic: answers with state.reply, or a fixed two-sentence reply. */
function anthropic(body: { stream?: boolean; messages: Array<{ role: string; content: unknown }> }) {
  lastLlmBodies.push(body as unknown as Record<string, unknown>)
  const text = state.reply || 'We build checkout pages and one-click upsells. Would you like to know more?'
  if (!body.stream) return json({ content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text }], stop_reason: 'end_turn' })
  const ev: unknown[] = [{ type: 'message_start', message: {} }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }]
  for (const w of text.match(/\S+\s*/g) ?? []) ev.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } })
  ev.push({ type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' })
  return sse(ev)
}

/** Upstash REST: GET /get/<key> and POST /pipeline [["SET", key, value, ...]]. */
function upstash(url: string, init: RequestInit) {
  if (state.kvDown) return new Response('down', { status: 500 })
  const path = url.slice('https://kv.test'.length)
  if (path.startsWith('/get/')) return json({ result: kv.get(decodeURIComponent(path.slice(5))) ?? null })
  if (path === '/pipeline') {
    const cmds = JSON.parse(String(init.body)) as string[][]
    return json(cmds.map((c) => { if (c[0] === 'SET') { kv.set(c[1], c[2]); return { result: 'OK' } } return { error: 'unsupported' } }))
  }
  return new Response('', { status: 404 })
}

export function installFetchMock() {
  calls.length = 0
  lastLlmBodies.length = 0
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push({ url, init })
    if (url.startsWith('https://kv.test/')) return upstash(url, init)
    if (url === 'https://api.anthropic.com/v1/messages') return anthropic(JSON.parse(String(init.body)))
    const u = new URL(url)
    if (SITE_PAGES[u.host]) { const p = SITE_PAGES[u.host][u.pathname.replace(/\/$/, '') || '/']; return p ? p() : new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } }) }
    if (u.host === 'evil.example') return page(html('<p>EVIL-CONTENT</p>'))
    if (url.startsWith('https://api.elevenlabs.io/')) {
      if (state.elevenHang) return new Promise<Response>((_, reject) => { // never answers; only the caller's timeout ends it
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })))
      })
      return new Response(new Uint8Array(4096).fill(7), { headers: { 'content-type': 'audio/mpeg' } }) // not real mp3: exercises the widget's fallback
    }
    if (/^https:\/\/[a-z0-9]+\.tts\.speech\.microsoft\.com\/cognitiveservices\/v1$/.test(url)) {
      if ((init.headers as Record<string, string>)['Ocp-Apim-Subscription-Key'] !== 'az_test_key') return new Response('', { status: 401 })
      return new Response(new Uint8Array(2048).fill(9), { headers: { 'content-type': 'audio/mpeg' } })
    }
    throw new Error('unexpected fetch ' + url)
  }) as typeof fetch
}

const MANAGED = ['SITE_ID', 'ALLOWED_DOMAINS', 'ADMIN_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'VERCEL', 'LEAD_MODE', 'VOICE_PROVIDER', 'AZURE_SPEECH_KEY', 'AZURE_SPEECH_REGION', 'TTS_TIMEOUT_MS']
export function baseEnv(extra: Record<string, string> = {}) {
  for (const k of MANAGED) delete process.env[k]
  Object.assign(process.env, {
    SITE_ID: 'checkoutchamp',
    ANTHROPIC_API_KEY: 'sk-ant-test-key-123456', ELEVENLABS_API_KEY: 'el_test_key', ELEVENLABS_VOICE_ID: 'VoiceId1234567890',
    WIDGET_KEY: 'pk_gracious_test_1234', WIDGET_SIGNING_SECRET: 'x'.repeat(40),
    ...extra,
  })
}
export const withRedis = () => Object.assign(process.env, { UPSTASH_REDIS_REST_URL: 'https://kv.test', UPSTASH_REDIS_REST_TOKEN: 'kv_token' })
export const ADMIN = 'a'.repeat(32)
export const adminReq = (path: string, body?: unknown, token = ADMIN) =>
  new Request(`https://assistant.vercel.app${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-real-ip': '7.7.7.7' }, body: body === undefined ? undefined : JSON.stringify(body) })
