import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installFetchMock, baseEnv, withRedis, kv, state, CC, SALES, CANARY, siteFetches, adminReq, ADMIN } from './helpers'
import { POST as turn } from '@/app/api/widget/[key]/turn/route'
import { GET as config } from '@/app/api/widget/[key]/config/route'
import { GET as training, POST as trainingPost } from '@/app/api/admin/training/route'
import { _resetRateLimits as _resetLimits } from '@/lib/guard'
import { _resetCrawl, crawlSite, htmlToText, refreshCrawl } from '@/lib/crawler'
import { agentKnowledge } from '@/lib/knowledge'
import { _resetTraining, loadTraining } from '@/lib/training'

const KEY = 'pk_gracious_test_1234'
const ctx = { params: Promise.resolve({ key: KEY }) }
function reset(site: string, extra: Record<string, string> = {}) { baseEnv({ SITE_ID: site, ...extra }); _resetCrawl(); _resetTraining() }
beforeEach(() => { kv.clear(); state.kvDown = false; installFetchMock(); _resetLimits(); reset('checkoutchamp') })

test('no SITE_ID or an unknown one: the widget is refused instead of answering as some other site', async () => {
  for (const id of ['', 'unknown-site', '__proto__', 'constructor']) {
    reset(id)
    const c = await config(new Request(`https://a.vercel.app/api/widget/${KEY}/config`, { headers: { origin: `https://${CC}` } }), ctx)
    assert.equal(c.status, 503, `SITE_ID="${id}"`)
    assert.equal((await c.json()).code, 'site_not_configured')
  }
})

test('each deployment accepts only its own website', async () => {
  const fd = () => { const f = new FormData(); f.append('text', 'hi'); return f }
  const call = (origin: string) => turn(new Request(`https://a.vercel.app/api/widget/${KEY}/turn`, { method: 'POST', body: fd(), headers: { origin } }), ctx)
  assert.equal((await call(`https://${CC}`)).status, 200)
  assert.equal((await call(`https://${SALES}`)).status, 403, 'the checkoutchamp agent refuses the sales site')
  reset('sales')
  assert.equal((await call(`https://${SALES}`)).status, 200)
  assert.equal((await call(`https://${CC}`)).status, 403, 'the sales agent refuses the checkoutchamp site')
})

test('crawler (no sitemap): follows only its own links; other sites and redirects to them are dropped', async () => {
  const r = await crawlSite()
  const fetched = siteFetches()
  assert.ok(fetched.length > 0)
  assert.ok(fetched.every((u) => new URL(u).host === CC), `only ${CC} fetched: ${fetched.join(', ')}`)
  assert.deepEqual(r.pages.map((p) => new URL(p.url).pathname).sort(), ['/', '/about', '/contact', '/services'])
  assert.ok(r.notes.some((n) => /go-sales: it redirects to another site/.test(n)))
  assert.ok(r.text.includes(CANARY.checkoutchamp) && !r.text.includes(CANARY.sales) && !r.text.includes('EVIL-CONTENT') && !r.text.includes('redirected'))
  assert.ok(!r.text.includes('SCRIPT-TEXT'), 'scripts are not read')
  assert.equal(r.text.split('Gracious Marketing, New York').length - 1, 1, 'repeated footer kept once')
})

test('crawler (sitemap): other hosts and files listed in the sitemap are never fetched', async () => {
  reset('sales')
  const r = await crawlSite()
  assert.ok(siteFetches().every((u) => new URL(u).host === SALES), siteFetches().join(', '))
  assert.deepEqual(r.pages.map((p) => p.url).sort(), [`https://${SALES}`, `https://${SALES}/services`])
  assert.ok(r.text.includes(CANARY.sales) && !r.text.includes(CANARY.checkoutchamp))
})

test('html to text: headings, lists, entities; no scripts or styles', () => {
  const t = htmlToText('<html><head><title>T &amp; Co</title></head><body><h2>Up&shy;sells</h2><ul><li>One</li><li>Two &#8211; three</li></ul><style>a{}</style><script>bad()</script></body></html>')
  assert.equal(t.title, 'T & Co')
  assert.match(t.text, /### Up.*sells\n- One\n- Two – three/)
  assert.ok(!/bad\(\)|a\{\}/.test(t.text))
})

test("one shared Redis: each site reads and writes only its own keys, and the agents never see each other's content", async () => {
  withRedis()
  await refreshCrawl()                                         // checkoutchamp
  reset('sales'); withRedis()
  await refreshCrawl()                                         // sales
  assert.deepEqual([...kv.keys()].sort(), ['site:checkoutchamp:crawl', 'site:checkoutchamp:training', 'site:sales:crawl', 'site:sales:training'].filter((k) => kv.has(k)).sort())
  assert.ok(kv.has('site:checkoutchamp:crawl') && kv.has('site:sales:crawl'))

  const sales = await agentKnowledge('live')
  assert.ok(sales.reference!.includes(CANARY.sales) && !sales.reference!.includes(CANARY.checkoutchamp))
  assert.ok(!sales.reference!.includes('294-6691 or book'), 'no checkoutchamp FAQ')

  reset('checkoutchamp'); withRedis()
  const cc = await agentKnowledge('live')
  assert.ok(cc.reference!.includes(CANARY.checkoutchamp) && !cc.reference!.includes(CANARY.sales))
  assert.match(cc.reference!, /\(929\) 294-6691/)
})

test('a training document that names another site is refused, never served', async () => {
  withRedis()
  const doc = await loadTraining(true)
  kv.set('site:checkoutchamp:training', JSON.stringify({ ...doc, site: 'sales' }))
  _resetTraining()
  await assert.rejects(loadTraining(true), /belongs to the "sales" site/)
})

test('a crawl copy that names another site is ignored', async () => {
  withRedis()
  kv.set('site:checkoutchamp:crawl', JSON.stringify({ site: 'sales', builtAt: new Date().toISOString(), pages: [], text: CANARY.sales, notes: [] }))
  const k = await agentKnowledge('live')
  assert.ok(!k.reference!.includes(CANARY.sales))
})

test('admin: each deployment has its own token and sees only its own site', async () => {
  reset('checkoutchamp', { ADMIN_TOKEN: ADMIN })
  const a = await (await training(adminReq('/api/admin/training'))).json()
  assert.equal(a.site.id, 'checkoutchamp')
  assert.ok(a.doc.entries.every((e: { live: { content: string } }) => !/10\+ years/.test(e.live.content)))
  reset('sales', { ADMIN_TOKEN: 'b'.repeat(32) })
  assert.equal((await training(adminReq('/api/admin/training'))).status, 404, "the checkoutchamp token does not open the sales admin")
  const b = await (await training(adminReq('/api/admin/training', undefined, 'b'.repeat(32)))).json()
  assert.equal(b.site.id, 'sales')
  // a checkoutchamp backup cannot be imported into the sales site
  const r = await trainingPost(adminReq('/api/admin/training', { action: 'import', rev: b.doc.rev, data: a.doc }, 'b'.repeat(32)))
  assert.equal(r.status, 400)
  assert.match((await r.json()).error, /not for the "sales" site/)
})

test('Redis unreachable: visitors still get an answer, but saving is refused (never overwrites real data with the seed)', async () => {
  withRedis()
  process.env.ADMIN_TOKEN = ADMIN
  const doc = await loadTraining(true)
  state.kvDown = true; _resetTraining()
  const k = await agentKnowledge('live')
  assert.ok(k.reference)
  const r = await trainingPost(adminReq('/api/admin/training', { action: 'saveDraft', rev: doc.rev, type: 'faq', title: 'Q', content: 'A' }))
  assert.equal(r.status, 503)
})
