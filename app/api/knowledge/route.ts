import { adminGate } from '@/lib/admin-auth'
import { checkForChanges, lastCheckedAt, refreshCrawl, savedCrawl, type CrawlResult } from '@/lib/crawler'
import { kvConfigured } from '@/lib/kv'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * The website content the assistant has read (private: "Authorization: Bearer <ADMIN_TOKEN>").
 *   GET  /api/knowledge             -> when it was read, which pages, anything that could not be read
 *   GET  /api/knowledge?text=1      -> the full text the assistant reads
 *   POST /api/knowledge             -> read the website again now (after changing pages)
 *   GET  /api/knowledge?refresh=1   -> same as POST, for Vercel Cron (CRON_SECRET also accepted)
 *   GET|POST /api/knowledge?check=1 -> quick check; re-reads the site only if its sitemap or homepage changed (CRON_SECRET ok)
 * A website "page published" webhook can POST /api/knowledge with "Authorization: Bearer <CRON_SECRET>".
 * Reading the site never uses the AI model.
 */
const info = (c: CrawlResult) => ({ builtAt: c.builtAt, changedAt: c.changedAt ?? c.builtAt, checkedAt: new Date(lastCheckedAt(c)).toISOString(), pages: c.pages, chars: c.text.length, notes: c.notes })

export async function GET(req: Request) {
  const url = new URL(req.url)
  const refresh = url.searchParams.get('refresh') === '1'
  const check = url.searchParams.get('check') === '1'
  const denied = await adminGate(req, refresh || check); if (denied) return denied
  if (refresh || check) return POST(req)
  const c = await savedCrawl()
  if (url.searchParams.get('text') === '1') {
    return new Response(c?.text ?? 'The website has not been read yet: POST /api/knowledge (or "Read the website now" in the admin page).', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  }
  return Response.json({ sharedStorage: kvConfigured(), crawl: c ? info(c) : null }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST(req: Request) {
  const denied = await adminGate(req, true); if (denied) return denied
  if (new URL(req.url).searchParams.get('check') === '1') {
    const r = await checkForChanges()
    return Response.json({ ok: !!r.crawl, changed: r.changed, reread: r.reread, crawl: r.crawl ? info(r.crawl) : null }, { headers: { 'cache-control': 'no-store' } })
  }
  const c = await refreshCrawl()
  if (!c) return Response.json({ ok: false, error: 'Could not read the website. The previous copy is kept. See the Vercel logs ([crawl]).' }, { status: 502 })
  return Response.json({ ok: true, crawl: info(c) }, { headers: { 'cache-control': 'no-store' } })
}
