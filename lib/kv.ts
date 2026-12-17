/**
 * Tiny shared key-value store on Upstash Redis (UPSTASH_REDIS_REST_URL + _TOKEN, or Vercel's KV_REST_API_URL + _TOKEN).
 * Without it, every function returns null / false and callers fall back to per-instance memory.
 */
function conn() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim().replace(/\/+$/, '')
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim()
  return url && token ? { url, token } : null
}
export const kvConfigured = () => !!conn()

/** ok:false = the store could not be read (as opposed to ok:true with value null = nothing saved under that key). */
export async function kvRead(key: string): Promise<{ ok: boolean; value: string | null }> {
  const c = conn(); if (!c) return { ok: false, value: null }
  try {
    const r = await fetch(`${c.url}/get/${encodeURIComponent(key)}`, { headers: { authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(3000) })
    if (!r.ok) return { ok: false, value: null }
    const v = ((await r.json()) as { result?: unknown }).result
    return { ok: true, value: typeof v === 'string' ? v : null }
  } catch { return { ok: false, value: null } }
}

export async function kvGet(key: string): Promise<string | null> {
  return (await kvRead(key)).value
}

/** ttlSec = 0 keeps the value until it is replaced (training data, the crawled site). */
export async function kvSet(key: string, value: string, ttlSec = 0): Promise<boolean> {
  const c = conn(); if (!c) return false
  const cmd = ttlSec > 0 ? ['SET', key, value, 'EX', String(Math.max(60, Math.floor(ttlSec)))] : ['SET', key, value]
  try {
    const r = await fetch(`${c.url}/pipeline`, {
      method: 'POST', headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' },
      body: JSON.stringify([cmd]), signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) return false
    const out = (await r.json()) as Array<{ error?: string }>
    return Array.isArray(out) && !out[0]?.error
  } catch { return false }
}
