import { createHash } from 'node:crypto'
import { after } from 'next/server'
import { kvGet, kvSet } from './kv'
import { currentSite, siteHost, siteKey } from './site'

/**
 * The website's own content, read from its pages and saved, so the assistant can answer from what the site says.
 *
 * Isolation: only pages on this site's own host are ever fetched (from its sitemap, or by following its links). A link,
 * sitemap entry or redirect to any other host, including the other Gracious Marketing site, is dropped.
 *
 * Change-driven: every KNOWLEDGE_CHECK_MINUTES (default 30, triggered by visitor activity) a quick check reads only the
 * sitemap (page list + "last modified" dates) and the homepage, and compares a fingerprint with the saved one. Only when
 * something changed is the whole site read again. A full re-read also happens when the copy is older than
 * KNOWLEDGE_REFRESH_MINUTES (default 1440 = daily; Vercel Cron calls /api/knowledge?refresh=1 daily), on demand from the
 * admin page, or from a "page published" webhook. None of this uses the AI model; visitors never wait for it.
 * Unchanged content also keeps the model's prompt cache valid, so repeat questions are billed at the cheap cached rate.
 */
export interface CrawledPage { url: string; title: string; chars: number }
export interface CrawlResult {
  site: string; builtAt: string; pages: CrawledPage[]; text: string; notes: string[]
  /** fingerprint of the sitemap entries + homepage text, for the quick change check */
  signature?: string
  /** when the text last actually changed */
  changedAt?: string
}

const MAX_PAGES = () => Math.min(150, Math.max(1, Number(process.env.CRAWL_MAX_PAGES) || 40))
const PAGE_CHARS = 12_000
const TOTAL_CHARS = 160_000
const SKIP_EXT = /\.(?:jpe?g|png|gif|webp|svg|ico|pdf|zip|mp4|mp3|webm|css|js|json|xml|txt|woff2?|ttf)(?:$|\?)/i
const refreshMs = () => Math.max(30, Number(process.env.KNOWLEDGE_REFRESH_MINUTES) || 1440) * 60_000
const checkMs = () => Math.max(5, Number(process.env.KNOWLEDGE_CHECK_MINUTES) || 30) * 60_000
const RELOAD_MS = 60_000   // how long one server instance trusts its in-memory copy before re-reading the shared one
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)
const UA = 'Mozilla/5.0 (compatible; SiteAssistantCrawler/1.0)'

let memory: CrawlResult | null = null
let memoryAt = 0
let checkedAt = 0
let building: Promise<CrawlResult | null> | null = null
let checking: Promise<CheckResult> | null = null

/** Only this site's host, https, no excluded paths. Returns the normalized URL or null. */
export function allowedUrl(raw: string, base?: string): string | null {
  let u: URL
  try { u = new URL(raw, base) } catch { return null }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && process.env.NODE_ENV === 'test')) return null
  if (u.host.toLowerCase() !== siteHost()) return null
  if (SKIP_EXT.test(u.pathname)) return null
  const ex = currentSite().crawlExclude ?? []
  if (ex.some((p) => u.pathname.toLowerCase().startsWith(p.toLowerCase()))) return null
  u.hash = ''
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$)/i.test(k)) u.searchParams.delete(k)
  return u.toString().replace(/\/$/, '') || u.toString()
}

async function get(url: string): Promise<{ body: string; type: string; finalUrl: string } | null> {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml;q=0.9,*/*;q=0.5' }, redirect: 'follow', signal: AbortSignal.timeout(10_000) })
    if (!r.ok) return null
    const len = Number(r.headers.get('content-length') ?? 0)
    if (len > 3_000_000) return null
    return { body: (await r.text()).slice(0, 3_000_000), type: r.headers.get('content-type') ?? '', finalUrl: r.url || url }
  } catch { return null }
}

const decode = (s: string) => s
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
  .replace(/&rdquo;|&ldquo;/gi, '"').replace(/&ndash;/gi, '-').replace(/&mdash;/gi, '-').replace(/&hellip;/gi, '...')
  .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '' })
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => { const c = parseInt(n, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '' })

/** Readable text from a page: headings, paragraphs, list items and links' text, without scripts, styles or markup. */
export function htmlToText(html: string): { title: string; description: string; text: string; links: string[] } {
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim())
  const description = decode(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(html)?.[1]
    ?? /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(html)?.[1] ?? '').trim()
  const links: string[] = []
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) links.push(decode(m[1]))
  let body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|form|select)\b[\s\S]*?<\/\1>/gi, ' ')
  body = body
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${'#'.repeat(Math.min(3, Number(n)) + 1)} `)
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|nav|h[1-6]|li|ul|ol|table|tr|blockquote|main|aside)>/gi, '\n')
    .replace(/<(td|th)[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
  const text = decode(body).split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter((l) => l && !/^[-#|\s]+$/.test(l)).join('\n')
  return { title, description, text, links }
}

async function sitemapEntries(): Promise<{ urls: string[]; stamp: string }> {
  const root = currentSite().siteUrl.replace(/\/+$/, '')
  const out = new Set<string>()
  const stamps: string[] = []
  const queue = [`${root}/sitemap.xml`, `${root}/sitemap_index.xml`, `${root}/wp-sitemap.xml`]
  const seen = new Set<string>()
  while (queue.length && seen.size < 12 && out.size < MAX_PAGES() * 3) {
    const sm = queue.shift()!
    if (seen.has(sm)) continue
    seen.add(sm)
    const r = await get(sm)
    if (!r || !/<(urlset|sitemapindex)\b/i.test(r.body)) continue
    const locs = [...r.body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decode(m[1].trim()))
    if (/<sitemapindex\b/i.test(r.body)) { for (const l of locs) { try { if (new URL(l).host.toLowerCase() === siteHost()) queue.push(l) } catch { /* skip */ } } continue }
    for (const u of r.body.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const loc = /<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/i.exec(u[1])
      const a = loc && allowedUrl(decode(loc[1].trim()))
      if (a) stamps.push(`${a} ${(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/i.exec(u[1])?.[1] ?? '')}`)
    }
    for (const l of locs) { const a = allowedUrl(l); if (a) out.add(a) }
  }
  return { urls: [...out], stamp: stamps.sort().join('\n') }
}

const signatureOf = (stamp: string, homeText: string) => hash(`${stamp}\n---\n${homeText}`)

/** The cheap change check: the sitemap and the homepage only. Null when the site could not be reached. */
export async function siteSignature(): Promise<string | null> {
  const { stamp } = await sitemapEntries()
  const r = await get(allowedUrl(currentSite().siteUrl)!)
  const homeText = r && /html/i.test(r.type) && allowedUrl(r.finalUrl) ? htmlToText(r.body).text : ''
  if (!stamp && !homeText) return null
  return signatureOf(stamp, homeText)
}

/** Reads the site. Lines that repeat on most pages (menus, footers) are kept once, on the first page. */
export async function crawlSite(): Promise<CrawlResult> {
  const site = currentSite()
  const notes: string[] = []
  const home = allowedUrl(site.siteUrl)!
  const limit = MAX_PAGES()
  const { urls: fromSitemap, stamp } = await sitemapEntries()
  let homeText = ''
  if (!fromSitemap.length) notes.push('No sitemap found: pages were found by following links from the homepage.')
  const queue = [home, ...(site.crawlStart ?? []).map((u) => allowedUrl(u, site.siteUrl)).filter((u): u is string => !!u), ...fromSitemap]
  const seen = new Set<string>()
  const pages: Array<{ url: string; title: string; description: string; lines: string[] }> = []
  const stopAt = Date.now() + Math.max(10, Number(process.env.CRAWL_BUDGET_SECONDS) || 40) * 1000   // stays inside Vercel Hobby's 60-second limit
  while (queue.length && pages.length < limit) {
    if (Date.now() > stopAt) { notes.push(`Stopped after ${pages.length} pages to stay within the time limit; raise CRAWL_BUDGET_SECONDS on a paid plan for more.`); break }
    const batch: string[] = []
    while (queue.length && batch.length < 6) { const u = queue.shift()!; if (!seen.has(u)) { seen.add(u); batch.push(u) } }
    const got = await Promise.all(batch.map(async (url) => ({ url, r: await get(url) })))
    for (const { url, r } of got) {
      if (!r || !/html/i.test(r.type)) continue
      const final = allowedUrl(r.finalUrl)
      if (!final) { notes.push(`Skipped ${url}: it redirects to another site.`); continue }
      const p = htmlToText(r.body)
      if (url === home) homeText = p.text
      if (!fromSitemap.length) for (const l of p.links) { const a = allowedUrl(l, final); if (a && !seen.has(a) && !queue.includes(a)) queue.push(a) }
      if (pages.length < limit) pages.push({ url: final, title: p.title, description: p.description, lines: p.text.split('\n') })
    }
  }
  // drop navigation / footer lines repeated across most pages (kept on the first page they appear on)
  const count = new Map<string, number>()
  for (const p of pages) for (const l of new Set(p.lines)) count.set(l, (count.get(l) ?? 0) + 1)
  const common = pages.length >= 3 ? new Set([...count].filter(([, n]) => n >= Math.max(3, pages.length * 0.6)).map(([l]) => l)) : new Set<string>()
  const keptOnce = new Set<string>()
  let total = 0
  const parts: string[] = []
  const list: CrawledPage[] = []
  for (const p of pages) {
    const lines = p.lines.filter((l) => { if (!common.has(l)) return true; if (keptOnce.has(l)) return false; keptOnce.add(l); return true })
    let body = lines.join('\n').slice(0, PAGE_CHARS)
    if (body.length < 200) notes.push(`${p.url} has almost no text in its HTML${p.description ? ' (its description was used)' : ''}. If this page is built with JavaScript, add its key facts as Knowledge entries in the admin page.`)
    if (p.description && !body.includes(p.description)) body = `${p.description}\n${body}`
    if (total + body.length > TOTAL_CHARS) { notes.push(`Stopped at ${list.length} pages: the text limit was reached.`); break }
    total += body.length
    parts.push(`=== PAGE: ${p.title || p.url}\nURL: ${p.url}\n${body}`)
    list.push({ url: p.url, title: p.title, chars: body.length })
  }
  if (!list.length) notes.push(`Could not read any page from ${site.siteUrl}.`)
  return { site: site.id, builtAt: new Date().toISOString(), pages: list, text: parts.join('\n\n'), notes: [...new Set(notes)].slice(0, 40), signature: signatureOf(stamp, homeText) }
}

/** Crawls now and saves the result. Keeps the previous copy if nothing could be read. */
export async function refreshCrawl(): Promise<CrawlResult | null> {
  if (building) return building
  building = (async () => {
    try {
      const prev = await savedCrawl()
      const r = await crawlSite()
      if (!r.pages.length) { console.error('[crawl] nothing read; previous copy kept', r.notes); return null }
      r.changedAt = prev && prev.text === r.text ? (prev.changedAt ?? prev.builtAt) : r.builtAt
      memory = r; memoryAt = Date.now(); checkedAt = Date.now()
      await kvSet(siteKey('crawl'), JSON.stringify(r))
      console.log('[crawl] built', JSON.stringify({ site: r.site, pages: r.pages.length, chars: r.text.length, changed: r.changedAt === r.builtAt }))
      return r
    } catch (e) { console.error('[crawl] failed:', (e as Error).message); return null }
    finally { building = null }
  })()
  return building
}

export interface CheckResult { changed: boolean; reread: boolean; crawl: CrawlResult | null }

/** The quick check: re-reads the whole site only when the sitemap or homepage changed since the last read. */
export async function checkForChanges(): Promise<CheckResult> {
  if (checking) return checking
  checking = (async (): Promise<CheckResult> => {
    try {
      const saved = await savedCrawl()
      if (!saved?.signature) { const r = await refreshCrawl(); return { changed: !!r, reread: true, crawl: r ?? saved } }
      const sig = await siteSignature()
      checkedAt = Date.now()
      await kvSet(siteKey('crawl-checked'), String(checkedAt))
      if (!sig || sig === saved.signature) return { changed: false, reread: false, crawl: saved }   // unreachable: keep what we have
      const r = await refreshCrawl()
      return { changed: !!r && r.changedAt === r.builtAt, reread: true, crawl: r ?? saved }
    } catch (e) { console.error('[crawl] check failed:', (e as Error).message); return { changed: false, reread: false, crawl: memory } }
    finally { checking = null }
  })()
  return checking
}

/** The saved crawl (never fetches pages itself). A copy belonging to another site is ignored. */
export async function savedCrawl(): Promise<CrawlResult | null> {
  const id = currentSite().id
  if (memory && memory.site === id && Date.now() - memoryAt < RELOAD_MS) return memory
  const raw = await kvGet(siteKey('crawl'))
  if (raw) { try { const r = JSON.parse(raw) as CrawlResult; if (r.site === id) { memory = r; memoryAt = Date.now() } } catch { /* rebuilt below */ } }
  const checked = Number(await kvGet(siteKey('crawl-checked'))) || 0
  if (checked > checkedAt) checkedAt = checked
  return memory && memory.site === id ? memory : null
}

/** When the site was last checked for changes (ms), at least as recent as the last full read. */
export function lastCheckedAt(c: CrawlResult | null): number { return Math.max(checkedAt, c ? Date.parse(c.builtAt) : 0) }

function background(job: () => Promise<unknown>) { try { after(job) } catch { void job() } }

/** For a visitor's turn: the saved crawl; in the background, a full read if missing or stale, else a quick change check. */
export async function crawledText(): Promise<string> {
  const r = await savedCrawl()
  if (process.env.NODE_ENV !== 'test' && !building && !checking) {
    if (!r || Date.now() - Date.parse(r.builtAt) > refreshMs()) background(refreshCrawl)
    else if (Date.now() - lastCheckedAt(r) > checkMs()) { checkedAt = Date.now(); background(checkForChanges) }
  }
  return r?.text ?? ''
}

export function _resetCrawl() { memory = null; memoryAt = 0; checkedAt = 0; building = null; checking = null }
