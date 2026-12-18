import { publicConfig, settings } from './config'
import { kvConfigured, kvRead, kvSet } from './kv'
import { currentSite, siteKey } from './site'
import { canSave, TrainingError } from './training'

/**
 * The assistant's profile, set on the admin page: its name (the widget header's title), the company name (the line under
 * it) and the greeting (the first message, with light formatting). Saved per site in Redis; an empty value falls back to
 * the site's defaults in sites/<id>.ts (or the WIDGET_* environment variables).
 */
export interface Profile { agentName: string; companyName: string; greeting: string }
interface Stored extends Partial<Profile> { site: string; updatedAt: string }

export const PROFILE_LIMITS = { agentName: 40, companyName: 80, greeting: 2000, greetingText: 600 }

const CACHE_MS = 30_000
let cache: { at: number; value: Stored | null } | null = null
let memory: Stored | null = null   // local development without Redis

async function stored(): Promise<Stored | null> {
  const id = currentSite().id
  if (!kvConfigured()) return memory && memory.site === id ? memory : null
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  const r = await kvRead(siteKey('profile'))
  if (!r.ok) return cache?.value ?? null
  let value: Stored | null = null
  if (r.value) { try { const v = JSON.parse(r.value) as Stored; if (v.site === id) value = v } catch { /* ignored */ } }
  cache = { at: Date.now(), value }
  return value
}

/** The defaults, before anything is saved on the admin page. */
export function defaultProfile(): Profile {
  const c = publicConfig()
  return { agentName: c.title, companyName: c.subtitle, greeting: settings().greeting }
}

export async function profileInfo(): Promise<{ profile: Profile; defaults: Profile; updatedAt?: string }> {
  const d = defaultProfile(), s = await stored()
  return {
    profile: { agentName: s?.agentName || d.agentName, companyName: s?.companyName || d.companyName, greeting: s?.greeting || d.greeting },
    defaults: d,
    ...(s ? { updatedAt: s.updatedAt } : {}),
  }
}

export async function currentProfile(): Promise<Profile> { return (await profileInfo()).profile }

const ALLOWED = new Set(['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'div', 'ul', 'ol', 'li', 'a'])
const RENAME: Record<string, string> = { b: 'strong', i: 'em', div: 'p' }
const escapeText = (t: string) => t.replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (t: string) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Keeps only light formatting in the greeting: bold, italic, underline, paragraphs, line breaks, lists and links
 * (http, https, mailto and tel only). Every attribute except a link's address is dropped, and so is every other tag
 * (its text is kept, except inside script and style). The widget sanitizes again when it shows the greeting.
 */
export function sanitizeGreeting(html: string): string {
  const src = String(html ?? '').replace(/\r\n?/g, '\n').replace(/<(script|style|template|iframe|object|svg)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  let out = ''
  const re = /<\/?([a-z][a-z0-9]*)\b([^>]*)>|<|>/gi
  let last = 0, m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    out += escapeText(src.slice(last, m.index)); last = re.lastIndex
    if (!m[1]) { out += m[0] === '<' ? '&lt;' : '&gt;'; continue }
    const tag = m[1].toLowerCase(), closing = m[0][1] === '/'
    if (!ALLOWED.has(tag)) continue
    const name = RENAME[tag] ?? tag
    if (tag === 'br') { out += '<br>'; continue }
    if (closing) { out += `</${name}>`; continue }
    if (tag === 'a') {
      const href = (m[2].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) ?? []).slice(1).find((v) => v !== undefined)?.trim() ?? ''
      out += /^(https?:\/\/|mailto:|tel:)/i.test(href) ? `<a href="${escapeAttr(href)}">` : '<a>'
      continue
    }
    out += `<${name}>`
  }
  out += escapeText(src.slice(last))
  return out
    .replace(/<p>\s*(<br>)?\s*<\/p>/g, '')            // empty paragraphs from the editor
    .replace(/(<br>\s*){3,}/g, '<br><br>')
    .replace(/^(\s|<br>)+|(\s|<br>)+$/g, '')
    .trim()
}

/** Plain text of the greeting, for length checks and for speaking it in voice mode. */
export function greetingText(html: string): string {
  return html.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li)>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim()
}

const oneLine = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

/** Saves the profile. An empty field goes back to the default. */
export async function saveProfile(body: Record<string, unknown>): Promise<Profile> {
  if (!canSave()) throw new TrainingError(503, 'Saving needs Upstash Redis: connect it in Vercel (Storage) and redeploy.')
  const agentName = oneLine(body.agentName, PROFILE_LIMITS.agentName)
  const companyName = oneLine(body.companyName, PROFILE_LIMITS.companyName)
  const greeting = sanitizeGreeting(String(body.greeting ?? '').slice(0, PROFILE_LIMITS.greeting * 2))
  const text = greetingText(greeting)
  if (greeting.length > PROFILE_LIMITS.greeting || text.length > PROFILE_LIMITS.greetingText) throw new TrainingError(400, `The greeting is too long. Keep it under ${PROFILE_LIMITS.greetingText} characters.`)
  const d = defaultProfile()
  const next: Stored = {
    site: currentSite().id, updatedAt: new Date().toISOString(),
    agentName: agentName && agentName !== d.agentName ? agentName : '',
    companyName: companyName && companyName !== d.companyName ? companyName : '',
    greeting: text && greeting !== d.greeting ? greeting : '',
  }
  if (kvConfigured()) { if (!(await kvSet(siteKey('profile'), JSON.stringify(next)))) throw new TrainingError(502, 'Could not save. Please try again.') }
  else memory = next
  cache = { at: Date.now(), value: next }
  return currentProfile()
}

/** The widget's public config with this site's saved profile applied. */
export async function widgetConfig(baseUrl: string) {
  const c = publicConfig(baseUrl), p = await currentProfile()
  return { ...c, title: p.agentName, agentName: p.agentName, subtitle: p.companyName, greeting: p.greeting }
}

export function _resetProfile() { cache = null; memory = null }
