import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installFetchMock, baseEnv, withRedis, kv, state, lastLlmBodies, adminReq, ADMIN, siteFetches } from './helpers'
import { GET as training, POST as trainingPost } from '@/app/api/admin/training/route'
import { POST as chat } from '@/app/api/admin/chat/route'
import { POST as runTestRoute } from '@/app/api/admin/tests/run/route'
import { GET as knowledgeGet, POST as knowledgePost } from '@/app/api/knowledge/route'
import { _resetRateLimits as _resetLimits } from '@/lib/guard'
import { _resetCrawl } from '@/lib/crawler'
import { _resetResults, checkReply } from '@/lib/evaluate'
import { agentKnowledge } from '@/lib/knowledge'
import { _resetTraining, type TrainingDoc } from '@/lib/training'
import { _resetWidgetKey } from '@/lib/widget-key'
import { _resetProfile, sanitizeGreeting } from '@/lib/profile'
import { GET as profileGet, POST as profilePost } from '@/app/api/admin/profile/route'
import { GET as widgetGet, POST as widgetPost } from '@/app/api/admin/widget/route'
import { GET as widgetConfig } from '@/app/api/widget/[key]/config/route'

beforeEach(() => { baseEnv({ ADMIN_TOKEN: ADMIN }); installFetchMock(); kv.clear(); state.reply = ''; _resetLimits(); _resetCrawl(); _resetTraining(); _resetResults(); _resetWidgetKey(); _resetProfile() })

async function load(): Promise<TrainingDoc> { return (await (await training(adminReq('/api/admin/training'))).json()).doc }
async function act(body: Record<string, unknown>) {
  const r = await trainingPost(adminReq('/api/admin/training', body))
  const j = await r.json()
  return { status: r.status, doc: j.doc as TrainingDoc, error: j.error as string | undefined }
}

test('the admin API is invisible without the token', async () => {
  for (const r of [await training(adminReq('/api/admin/training', undefined, 'wrong-token-wrong-token-wrong')), await training(new Request('https://a/api/admin/training'))]) assert.equal(r.status, 404)
  delete process.env.ADMIN_TOKEN
  assert.equal((await training(adminReq('/api/admin/training'))).status, 404, 'no ADMIN_TOKEN set = no admin at all')
})

test('starts from the site seed, all published', async () => {
  const doc = await load()
  assert.equal(doc.site, 'checkoutchamp')
  assert.equal(doc.entries.length, 4); assert.ok(doc.entries.every((e) => e.live && !e.draft))
  assert.equal(doc.tests.length, 6)
})

test('drafts: a new FAQ is used in the test chat but not by visitors until published', async () => {
  let doc = await load()
  const r = await act({ action: 'saveDraft', rev: doc.rev, type: 'faq', title: 'Do you offer maintenance?', content: 'Yes, monthly MAINT-PLAN-123 retainers.', tags: 'care, support' })
  assert.equal(r.status, 200); doc = r.doc
  const added = doc.entries.find((e) => e.draft?.title === 'Do you offer maintenance?')!
  assert.deepEqual(added.draft!.tags, ['care', 'support']); assert.equal(added.live, null)

  assert.ok(!(await agentKnowledge('live')).reference!.includes('MAINT-PLAN-123'), 'visitors do not see drafts')
  assert.ok((await agentKnowledge('draft')).reference!.includes('MAINT-PLAN-123'), 'the test chat does')

  const c = await chat(adminReq('/api/admin/chat', { message: 'Do you offer maintenance?', mode: 'draft' }))
  assert.equal(c.status, 200)
  assert.ok(JSON.stringify(lastLlmBodies.at(-1)).includes('MAINT-PLAN-123'))

  doc = (await act({ action: 'publish', rev: doc.rev, id: added.id })).doc
  assert.ok((await agentKnowledge('live')).reference!.includes('MAINT-PLAN-123'), 'published: visitors get it')
})

test('editing a published entry keeps the published answer live until the edit is published; discard reverts', async () => {
  let doc = await load()
  const faq = doc.entries.find((e) => e.type === 'faq')!
  doc = (await act({ action: 'saveDraft', rev: doc.rev, id: faq.id, title: faq.live!.title, content: 'Call NEW-NUMBER-555.' })).doc
  assert.ok((await agentKnowledge('live')).reference!.includes('294-6691'))
  assert.ok(!(await agentKnowledge('live')).reference!.includes('NEW-NUMBER-555'))
  assert.ok((await agentKnowledge('draft')).reference!.includes('NEW-NUMBER-555'))
  doc = (await act({ action: 'discardDraft', rev: doc.rev, id: faq.id })).doc
  assert.equal(doc.entries.find((e) => e.id === faq.id)!.draft, null)
})

test('instructions go into the system prompt, FAQs into the reference material', async () => {
  let doc = await load()
  doc = (await act({ action: 'saveDraft', rev: doc.rev, type: 'instruction', title: 'Tone', content: 'Always mention RULE-TONE-9.' })).doc
  await act({ action: 'publish', rev: doc.rev, id: '*' })
  const k = await agentKnowledge('live')
  assert.match(k.instructions, /Tone: Always mention RULE-TONE-9\./)
  assert.ok(!k.reference!.includes('RULE-TONE-9'))
})

test('two people editing: the second save on an old revision is refused (409), nothing is overwritten', async () => {
  const doc = await load()
  assert.equal((await act({ action: 'saveDraft', rev: doc.rev, type: 'faq', title: 'A', content: 'first' })).status, 200)
  const second = await act({ action: 'saveDraft', rev: doc.rev, type: 'faq', title: 'B', content: 'second' })
  assert.equal(second.status, 409)
  const now = await load()
  assert.ok(now.entries.some((e) => e.draft?.title === 'A') && !now.entries.some((e) => e.draft?.title === 'B'))
})

test('history: a deleted entry can be restored', async () => {
  let doc = await load()
  const e = doc.entries[0]
  doc = (await act({ action: 'deleteEntry', rev: doc.rev, id: e.id })).doc
  assert.ok(!doc.entries.some((x) => x.id === e.id))
  const h = doc.history.find((x) => x.action === 'deleted')!
  doc = (await act({ action: 'restore', rev: doc.rev, at: h.at, id: h.id })).doc
  assert.deepEqual(doc.entries.find((x) => x.id === e.id), e)
})

test('bad input is refused', async () => {
  const doc = await load()
  assert.equal((await act({ action: 'saveDraft', rev: doc.rev, type: 'faq', title: '', content: 'x' })).status, 400)
  assert.equal((await act({ action: 'saveDraft', rev: doc.rev, type: 'script', title: 'x', content: 'x' })).status, 400)
  assert.equal((await act({ action: 'nope', rev: doc.rev })).status, 400)
  assert.equal((await act({ action: 'saveTest', rev: doc.rev, question: '  ' })).status, 400)
})

test("on Vercel without Redis, saving is refused with a clear message; with Redis it is saved under this site's key", async () => {
  process.env.VERCEL = '1'
  let doc = await load()
  const r = await act({ action: 'saveDraft', rev: doc.rev, type: 'faq', title: 'Q', content: 'A' })
  assert.equal(r.status, 503); assert.match(r.error!, /Upstash Redis/)
  withRedis(); _resetTraining()
  doc = await load()
  assert.equal((await act({ action: 'saveDraft', rev: doc.rev, type: 'faq', title: 'Q', content: 'A' })).status, 200)
  assert.equal(JSON.parse(kv.get('site:checkoutchamp:training')!).entries.length, 5)
})

test('backup: export (GET) and import back', async () => {
  let doc = await load()
  const backup = structuredClone(doc)
  doc = (await act({ action: 'deleteTest', rev: doc.rev, id: doc.tests[0].id })).doc
  assert.equal(doc.tests.length, 5)
  doc = (await act({ action: 'import', rev: doc.rev, data: backup })).doc
  assert.equal(doc.tests.length, 6); assert.equal(doc.entries.length, 4)
})

test('test checks: include (with alternatives), exclude and the contact form', () => {
  assert.deepEqual(checkReply({ include: ['checkout', 'upsell | bump'], exclude: ['$'], handoff: 'any' }, 'We build Checkout pages and order bumps.'), { pass: true, failures: [], handoff: false })
  const r = checkReply({ include: ['Konnektive'], exclude: ['$'], handoff: 'yes' }, 'It costs $500.')
  assert.equal(r.pass, false)
  assert.deepEqual(r.failures, ['missing "Konnektive"', 'contains "$"', 'expected the contact form'])
  assert.equal(checkReply({ include: [], exclude: [], handoff: 'no' }, 'Please share your preferred contact details, and our team will follow up.').pass, false)
})

test('running a test: uses the real pipeline, records the result, and can run against drafts or live', async () => {
  const doc = await load()
  const t = doc.tests.find((x) => x.question.includes('Konnektive'))!
  state.reply = 'Yes, we build Konnektive CRM integrations.'
  const ok = await (await runTestRoute(adminReq('/api/admin/tests/run', { id: t.id, mode: 'live' }))).json()
  assert.equal(ok.pass, true); assert.equal(ok.mode, 'live')
  state.reply = 'We only do Shopify.'
  const bad = await (await runTestRoute(adminReq('/api/admin/tests/run', { id: t.id, mode: 'draft' }))).json()
  assert.equal(bad.pass, false); assert.deepEqual(bad.failures, ['missing "Konnektive"'])
  const all = await (await training(adminReq('/api/admin/training'))).json()
  assert.equal(all.results[t.id].pass, false, 'the latest result is kept')
  assert.equal((await runTestRoute(adminReq('/api/admin/tests/run', { id: 'missing', mode: 'live' }))).status, 404)
})

test('website knowledge: read on demand, listed for the admin, cron-able with CRON_SECRET', async () => {
  assert.equal((await (await knowledgeGet(adminReq('/api/knowledge'))).json()).crawl, null)
  const r = await (await knowledgePost(adminReq('/api/knowledge', {}))).json()
  assert.equal(r.ok, true); assert.equal(r.crawl.pages.length, 4)
  const text = await (await knowledgeGet(adminReq('/api/knowledge?text=1'))).text()
  assert.match(text, /=== PAGE: Services/)
  process.env.CRON_SECRET = 'c'.repeat(20)
  try {
    assert.equal((await knowledgeGet(adminReq('/api/knowledge?refresh=1', undefined, 'c'.repeat(20)))).status, 200)
    assert.equal((await knowledgeGet(adminReq('/api/knowledge', undefined, 'c'.repeat(20)))).status, 404, 'the cron secret only refreshes')
  } finally { delete process.env.CRON_SECRET }
})

test('change-driven reading: the quick check re-reads the site only when its sitemap or homepage changed', async () => {
  baseEnv({ ADMIN_TOKEN: ADMIN, SITE_ID: 'sales' }); _resetCrawl()
  state.salesServicesExtra = ''; state.salesServicesLastmod = '2026-01-01'
  try {
    const first = await (await knowledgePost(adminReq('/api/knowledge', {}))).json()
    assert.equal(first.ok, true)
    const pageFetches = () => siteFetches().filter((u) => /\/services$/.test(u)).length
    const before = pageFetches()

    // nothing changed: only the sitemap and homepage are fetched, the services page is not read again
    let c = await (await knowledgePost(adminReq('/api/knowledge?check=1', {}))).json()
    assert.equal(c.changed, false); assert.equal(c.reread, false)
    assert.equal(pageFetches(), before, 'no full re-read when nothing changed')
    assert.equal(c.crawl.builtAt, first.crawl.builtAt)

    // the services page is edited and its sitemap date moves: the site is read again and the new text is picked up
    state.salesServicesExtra = ' NEW-SERVICE-PPC.'; state.salesServicesLastmod = '2026-12-17'
    c = await (await knowledgePost(adminReq('/api/knowledge?check=1', {}))).json()
    assert.equal(c.changed, true); assert.equal(c.reread, true)
    assert.ok(pageFetches() > before)
    assert.ok((await agentKnowledge('live')).reference!.includes('NEW-SERVICE-PPC'))

    // the cron secret may run the quick check too (for a "page published" webhook)
    process.env.CRON_SECRET = 'c'.repeat(20)
    assert.equal((await knowledgePost(adminReq('/api/knowledge?check=1', {}, 'c'.repeat(20)))).status, 200)
  } finally { state.salesServicesExtra = ''; state.salesServicesLastmod = '2026-01-01'; delete process.env.CRON_SECRET }
})

test('install tab: shows the key; a new key replaces it, and the old one works only for the grace period', async () => {
  withRedis()
  const ENV_KEY = 'pk_gracious_test_1234'
  const cfg = (key: string) => widgetConfig(new Request(`https://a.vercel.app/api/widget/${key}/config`, { headers: { origin: 'https://checkoutchamp.graciousmarketing.com' } }), { params: Promise.resolve({ key }) })
  assert.equal((await widgetGet(adminReq('/api/admin/widget', undefined, 'wrong'.repeat(6)))).status, 404, 'admin only')
  let info = await (await widgetGet(adminReq('/api/admin/widget'))).json()
  assert.equal(info.key, ENV_KEY); assert.equal(info.source, 'environment')

  info = await (await widgetPost(adminReq('/api/admin/widget', { action: 'regenerate', graceDays: 7 }))).json()
  assert.match(info.key, /^pk_checkoutchamp_[A-Za-z0-9_-]{16}$/); assert.equal(info.source, 'generated'); assert.equal(info.previous, ENV_KEY)
  assert.equal((await cfg(info.key)).status, 200, 'the new key works')
  assert.equal((await cfg(ENV_KEY)).status, 200, 'the old key still works during the grace period')
  assert.ok(kv.has('site:checkoutchamp:widget-key'))

  _resetWidgetKey()   // another server instance: reads the saved key
  assert.equal((await cfg(info.key)).status, 200)

  const second = await (await widgetPost(adminReq('/api/admin/widget', { action: 'regenerate', graceDays: 0 }))).json()
  assert.notEqual(second.key, info.key); assert.equal(second.previous, undefined)
  assert.equal((await cfg(info.key)).status, 404, 'with no grace period the old key stops at once')
  assert.equal((await cfg(ENV_KEY)).status, 404, 'WIDGET_KEY no longer works once a key was generated')
  assert.equal((await cfg(second.key)).status, 200)

  // the other site's deployment, on the same Redis, does not pick up this key
  baseEnv({ ADMIN_TOKEN: ADMIN, SITE_ID: 'sales' }); withRedis(); _resetWidgetKey()
  const sales = await (await widgetGet(adminReq('/api/admin/widget'))).json()
  assert.equal(sales.key, ENV_KEY); assert.equal(sales.source, 'environment')
})

test('uploaded files: long text up to the entry limit is kept with its file name, and old history is dropped to keep the saved data small', async () => {
  withRedis(); _resetTraining()
  let doc = await load()
  const big = 'Konnektive migration step. '.repeat(3800)                        // ~100k characters, as read from an uploaded PDF
  let r = await act({ action: 'saveDraft', rev: doc.rev, type: 'knowledge', title: 'Migration guide', content: big + 'EXTRA-TAIL', source: { name: 'migration-guide.pdf', size: 24_000_000 } })
  assert.equal(r.status, 200); doc = r.doc
  const e = doc.entries.find((x) => x.draft?.title === 'Migration guide')!
  assert.equal(e.draft!.content.length, 100_000, 'cut at the entry limit')
  assert.deepEqual(e.draft!.source, { name: 'migration-guide.pdf', size: 24_000_000 })
  doc = (await act({ action: 'publish', rev: doc.rev, id: e.id })).doc
  assert.equal(doc.entries.find((x) => x.id === e.id)!.live!.source!.name, 'migration-guide.pdf', 'the file name stays when published')
  assert.ok((await agentKnowledge('live')).reference!.includes('Konnektive migration step.'))

  // Many edits of a large entry: each history item keeps a full copy, so the oldest ones are dropped to stay under the size cap.
  for (let i = 0; i < 45; i++) { r = await act({ action: 'saveDraft', rev: doc.rev, id: e.id, title: 'Migration guide', content: `${i} ${big}` }); assert.equal(r.status, 200); doc = r.doc }
  const saved = kv.get('site:checkoutchamp:training')!
  assert.ok(saved.length <= 4_000_000, `saved data stays under the cap (${saved.length})`)
  assert.ok(doc.history.length < 46 && doc.history.length > 10, `old history trimmed (${doc.history.length} kept)`)
  assert.equal(doc.history[0].action, 'edited draft', 'the newest history is kept')
})

test('greeting formatting: keeps bold, italic, underline, lists and safe links; drops everything else', () => {
  assert.equal(sanitizeGreeting('<b>Hi</b> <i>there</i> <u>u</u>'), '<strong>Hi</strong> <em>there</em> <u>u</u>')
  assert.equal(sanitizeGreeting('<div>One</div><div><br></div><div>Two</div>'), '<p>One</p><p>Two</p>')
  assert.equal(sanitizeGreeting('<ul><li>A</li><li>B</li></ul>'), '<ul><li>A</li><li>B</li></ul>')
  assert.equal(sanitizeGreeting('<a href="https://x.com/a?b=1&c=2" onclick="evil()">x</a>'), '<a href="https://x.com/a?b=1&amp;c=2">x</a>')
  assert.equal(sanitizeGreeting('<a href="javascript:alert(1)">x</a>'), '<a>x</a>')
  assert.equal(sanitizeGreeting('<img src=x onerror=alert(1)>Hi<script>alert(1)</script><span style="color:red">!</span>'), 'Hi!')
  assert.equal(sanitizeGreeting('<p class="x" style="y">5 < 6 & 7 > 3</p>'), '<p>5 &lt; 6 &amp; 7 &gt; 3</p>')
})

test('name & greeting: saved per site, shown in the widget header and greeting, used as the assistant name, reset to defaults', async () => {
  withRedis()
  const def = await (await profileGet(adminReq('/api/admin/profile'))).json()
  assert.equal(def.profile.agentName, 'Gracious Marketing'); assert.equal(def.profile.companyName, 'Checkout Champ developer')
  assert.match(def.profile.greeting, /Gracious Marketing assistant/)

  const r = await profilePost(adminReq('/api/admin/profile', { agentName: '  Ava  ', companyName: 'Gracious Marketing', greeting: '<div><b>Hi, I am Ava!</b></div><div>Ask about <i>Checkout Champ</i>.</div><img src=x onerror=1>' }))
  assert.equal(r.status, 200)
  const saved = (await r.json()).profile
  assert.deepEqual(saved, { agentName: 'Ava', companyName: 'Gracious Marketing', greeting: '<p><strong>Hi, I am Ava!</strong></p><p>Ask about <em>Checkout Champ</em>.</p>' })
  assert.ok(kv.get('site:checkoutchamp:profile'), 'stored under this site\'s key')

  const KEY = process.env.WIDGET_KEY!
  const cfg = await (await widgetConfig(new Request(`https://a.vercel.app/api/widget/${KEY}/config`, { headers: { origin: 'https://checkoutchamp.graciousmarketing.com' } }), { params: Promise.resolve({ key: KEY }) })).json()
  assert.equal(cfg.title, 'Ava'); assert.equal(cfg.agentName, 'Ava'); assert.equal(cfg.subtitle, 'Gracious Marketing'); assert.equal(cfg.greeting, saved.greeting)
  assert.equal(cfg.headerLogoUrl, 'https://a.vercel.app/brand/gm-logo.png'); assert.equal(cfg.avatarUrl, 'https://a.vercel.app/brand/gm-mark.png')

  await chat(adminReq('/api/admin/chat', { message: 'Who are you?', mode: 'live' }))
  assert.match(JSON.stringify(lastLlmBodies.at(-1)), /Your name is Ava\./)

  assert.equal((await profilePost(adminReq('/api/admin/profile', { agentName: 'A', companyName: 'B', greeting: 'x'.repeat(700) }))).status, 400, 'greeting too long')
  const reset = (await (await profilePost(adminReq('/api/admin/profile', { agentName: '', companyName: '', greeting: '' }))).json()).profile
  assert.deepEqual(reset, def.profile, 'empty fields go back to the defaults')
})
