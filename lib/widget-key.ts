import { randomBytes } from 'node:crypto'
import { PUBLIC_KEY_RE, settings } from './config'
import { kvConfigured, kvRead, kvSet } from './kv'
import { currentSite, siteKey } from './site'
import { canSave, TrainingError } from './training'

/**
 * The public key in the embed script (<script ... data-key="pk_...">).
 *
 * It starts as WIDGET_KEY from the environment. "Generate a new key" on the admin page saves a new one (in this site's
 * Redis keys), which then replaces WIDGET_KEY. The previous key can keep working for a grace period, so the website keeps
 * its assistant until it has been updated with the new script.
 */
export interface StoredKey { site: string; current: string; createdAt: string; previous?: string; previousUntil?: string }
export interface KeyInfo { key: string; source: 'environment' | 'generated'; createdAt?: string; previous?: string; previousUntil?: string }

const CACHE_MS = 30_000
let cache: { at: number; value: StoredKey | null } | null = null
let memory: StoredKey | null = null   // local development without Redis

async function stored(): Promise<StoredKey | null> {
  const id = currentSite().id
  if (!kvConfigured()) return memory && memory.site === id ? memory : null
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  const r = await kvRead(siteKey('widget-key'))
  if (!r.ok) return cache?.value ?? null   // storage unreachable: keep the last known key (or WIDGET_KEY)
  let value: StoredKey | null = null
  if (r.value) { try { const v = JSON.parse(r.value) as StoredKey; if (v.site === id && PUBLIC_KEY_RE.test(v.current)) value = v } catch { /* ignored */ } }
  cache = { at: Date.now(), value }
  return value
}

const previousValid = (s: StoredKey) => !!s.previous && !!s.previousUntil && Date.parse(s.previousUntil) > Date.now()

export async function keyInfo(): Promise<KeyInfo> {
  const s = await stored()
  if (!s) return { key: settings().widgetKey, source: 'environment' }
  return { key: s.current, source: 'generated', createdAt: s.createdAt, ...(previousValid(s) ? { previous: s.previous, previousUntil: s.previousUntil } : {}) }
}

/** The key to put in the embed script. */
export async function currentWidgetKey(): Promise<string> { return (await keyInfo()).key }

/** Is this key accepted right now (the current one, or the previous one during its grace period)? */
export async function widgetKeyAccepted(key: string): Promise<boolean> {
  if (!PUBLIC_KEY_RE.test(key)) return false
  const s = await stored()
  if (!s) { const env = settings().widgetKey; return !!env && key === env }
  return key === s.current || (previousValid(s) && key === s.previous)
}

/** Makes a new key. The old one keeps working for `graceDays` (0 = stops at once). */
export async function regenerateWidgetKey(graceDays: number): Promise<KeyInfo> {
  if (!canSave()) throw new TrainingError(503, 'Saving needs Upstash Redis: connect it in Vercel (Storage) and redeploy.')
  const days = Math.min(30, Math.max(0, Math.floor(Number(graceDays) || 0)))
  const site = currentSite()
  cache = null
  const old = await currentWidgetKey()
  const next: StoredKey = { site: site.id, current: `pk_${site.id}_${randomBytes(12).toString('base64url')}`, createdAt: new Date().toISOString() }
  if (old && days > 0) { next.previous = old; next.previousUntil = new Date(Date.now() + days * 86_400_000).toISOString() }
  if (kvConfigured()) await kvSet(siteKey('widget-key'), JSON.stringify(next))
  else memory = next
  cache = { at: Date.now(), value: next }
  console.log('[widget-key] regenerated', JSON.stringify({ site: site.id, graceDays: days }))
  return keyInfo()
}

export function _resetWidgetKey() { cache = null; memory = null }
