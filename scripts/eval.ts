/**
 * Runs a deployment's test suite from the command line (e.g. before publishing, or in CI).
 *
 *   ADMIN_TOKEN=... npm run eval -- --url https://your-checkoutchamp-assistant.vercel.app [--mode live|draft]
 *
 * Each deployment has its own tests and token, so run it once per site. Exits with code 1 if any test fails.
 */
const arg = (name: string, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] ?? d : d }
const url = arg('url').replace(/\/+$/, '')
const mode = arg('mode', 'live') === 'draft' ? 'draft' : 'live'
const token = (process.env.ADMIN_TOKEN ?? '').trim()
if (!url || !token) { console.error('Usage: ADMIN_TOKEN=... npm run eval -- --url https://your-deployment.vercel.app [--mode live|draft]'); process.exit(2) }

const call = async <T>(path: string, body?: unknown): Promise<T> => {
  const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  if (r.status === 404) throw new Error(`${path}: not found (wrong URL or ADMIN_TOKEN?)`)
  const j = await r.json() as T & { error?: string }
  if (!r.ok) throw new Error(`${path}: ${j.error ?? r.status}`)
  return j
}

type Test = { id: string; question: string }
type Result = { pass: boolean; failures: string[]; reply: string; ms: number }

const main = async () => {
  const { site, doc } = await call<{ site: { id: string; url: string }; doc: { tests: Test[] } }>('/api/admin/training')
  console.log(`Site: ${site.id} (${site.url}) · ${doc.tests.length} tests · knowledge: ${mode === 'draft' ? 'with drafts' : 'published only'}\n`)
  let failed = 0
  for (const t of doc.tests) {
    try {
      const r = await call<Result>('/api/admin/tests/run', { id: t.id, mode })
      if (!r.pass) failed++
      console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${t.question}  (${(r.ms / 1000).toFixed(1)}s)`)
      if (!r.pass) console.log(`      ${r.failures.join('; ')}\n      reply: ${r.reply.replace(/\s+/g, ' ').slice(0, 300)}`)
    } catch (e) { failed++; console.log(`ERROR ${t.question}: ${(e as Error).message}`) }
  }
  console.log(`\n${doc.tests.length - failed} of ${doc.tests.length} passed.`)
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error((e as Error).message); process.exit(2) })
