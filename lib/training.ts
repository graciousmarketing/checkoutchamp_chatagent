import { randomUUID } from 'node:crypto'
import type { EntryType } from '@/sites'
import { kvConfigured, kvRead, kvSet } from './kv'
import { CONTENT_MAX, DOC_MAX_CHARS } from './training-limits'
import { currentSite, siteKey } from './site'

/**
 * The site's training data: FAQs, instructions and knowledge articles, plus its test cases.
 *
 * Every entry has a published version (what visitors get) and an optional draft (what you are working on). Drafts are
 * only used in the admin page's test chat and test runs until you publish them, so you can change and test the agent
 * without affecting visitors.
 *
 * Storage: one document per site in Upstash Redis, under "site:<SITE_ID>:training". The document also records its site id
 * and is refused if it ever names another site. Without Redis (local development) it lives in memory; on Vercel, saving
 * without Redis is refused, because changes would be lost on the next cold start.
 */
/** `source` is set when the content was read from an uploaded file (only its text is kept, not the file). */
export interface FileSource { name: string; size: number }
export interface Version { title: string; content: string; tags: string[]; at: string; source?: FileSource }
export interface Entry { id: string; type: EntryType; createdAt: string; live: Version | null; draft: Version | null }
export interface TestCase {
  id: string; question: string; include: string[]; exclude: string[]; handoff: 'yes' | 'no' | 'any'; notes: string; updatedAt: string
}
export interface HistoryItem { at: string; action: string; kind: 'entry' | 'test' | 'all'; id: string; label: string; before: Entry | TestCase | null }
export interface TrainingDoc { v: 1; site: string; rev: number; updatedAt: string; entries: Entry[]; tests: TestCase[]; history: HistoryItem[] }

export class TrainingError extends Error { constructor(readonly status: number, message: string) { super(message) } }

const TYPES: EntryType[] = ['faq', 'instruction', 'knowledge']
const LIMITS = { entries: 500, tests: 300, history: 60, title: 300, content: CONTENT_MAX, tag: 40, tags: 12, phrase: 200, phrases: 12 }
const now = () => new Date().toISOString()
let memory: TrainingDoc | null = null
let cache: { at: number; doc: TrainingDoc } | null = null
const CACHE_MS = 15_000

function seedDoc(): TrainingDoc {
  const site = currentSite(), at = now()
  return {
    v: 1, site: site.id, rev: 1, updatedAt: at, history: [],
    entries: site.seed.entries.map((e) => ({ id: randomUUID(), type: e.type, createdAt: at, live: { title: e.title, content: e.content, tags: e.tags ?? [], at }, draft: null })),
    tests: site.seed.tests.map((t) => ({ id: randomUUID(), question: t.question, include: t.include ?? [], exclude: t.exclude ?? [], handoff: t.handoff ?? 'any', notes: t.notes ?? '', updatedAt: at })),
  }
}

export const canSave = () => kvConfigured() || !process.env.VERCEL

/** The site's training data (cached for a few seconds per server instance). */
export async function loadTraining(fresh = false): Promise<TrainingDoc> {
  const id = currentSite().id
  if (!fresh && cache && cache.doc.site === id && Date.now() - cache.at < CACHE_MS) return cache.doc
  let doc: TrainingDoc | null = null
  if (kvConfigured()) {
    const r = await kvRead(siteKey('training'))
    if (!r.ok) {
      // The store could not be read: answer from the last good copy, and never save (that could overwrite real data with the seed)
      if (fresh) throw new TrainingError(503, 'The training data could not be read just now. Nothing was changed; please try again.')
      if (cache && cache.doc.site === id) return cache.doc
      return seedDoc()
    }
    if (r.value) {
      try { doc = JSON.parse(r.value) as TrainingDoc } catch { throw new TrainingError(500, 'The stored training data is unreadable. Import a backup to replace it.') }
      if (doc.site !== id) throw new TrainingError(500, `The stored training data belongs to the "${doc.site}" site, not "${id}". Check SITE_ID and the Redis database.`)
    } else {
      doc = seedDoc()                                   // first run: start from the site's seed, saved so every instance shares the same ids
      await kvSet(siteKey('training'), JSON.stringify(doc))
    }
  } else {
    if (memory && memory.site !== id) memory = null
    doc = memory ??= seedDoc()
  }
  cache = { at: Date.now(), doc }
  return doc
}

/** Serializes the doc, dropping the oldest history until it fits DOC_MAX_CHARS (large uploads make history heavy). */
export function fitDoc(doc: TrainingDoc): string {
  let json = JSON.stringify(doc)
  if (json.length <= DOC_MAX_CHARS) return json
  const sizes = doc.history.map((h) => JSON.stringify(h).length + 1)
  let total = json.length
  while (total > DOC_MAX_CHARS && doc.history.length > 1) { total -= sizes.pop()!; doc.history.pop() }
  json = JSON.stringify(doc)
  if (json.length > DOC_MAX_CHARS) throw new TrainingError(413, `The training data would be too large to save (${(json.length / 1e6).toFixed(1)} million characters, the limit is ${DOC_MAX_CHARS / 1e6} million). Shorten or delete some long entries first.`)
  return json
}

async function save(doc: TrainingDoc): Promise<void> {
  if (!canSave()) throw new TrainingError(503, 'Saving needs Upstash Redis: connect it in Vercel (Storage) and redeploy. Without it, changes would be lost.')
  const json = fitDoc(doc)
  if (kvConfigured() && !(await kvSet(siteKey('training'), json))) throw new TrainingError(502, 'Could not save. Please try again.')
  if (!kvConfigured()) memory = doc
  cache = { at: Date.now(), doc }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '')
const list = (v: unknown, maxItems: number, maxLen: number) =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems)
const label = (e: Entry) => `${e.type}: ${(e.draft ?? e.live)?.title ?? ''}`.slice(0, 120)

function logChange(doc: TrainingDoc, action: string, kind: HistoryItem['kind'], id: string, lbl: string, before: Entry | TestCase | null) {
  doc.history = [{ at: now(), action, kind, id, label: lbl, before: before ? structuredClone(before) : null }, ...doc.history].slice(0, LIMITS.history)
}

/**
 * Applies one change. `rev` must be the revision the change was made on: if someone else saved in between, the change is
 * refused (409) instead of overwriting their work.
 */
export async function applyTrainingAction(body: Record<string, unknown>): Promise<TrainingDoc> {
  const doc = structuredClone(await loadTraining(true))
  if (body.rev !== doc.rev) throw new TrainingError(409, 'Someone else changed the training data. Reload to see the latest version, then try again.')
  const action = String(body.action ?? '')
  const findEntry = (id: unknown) => { const e = doc.entries.find((x) => x.id === id); if (!e) throw new TrainingError(404, 'That entry no longer exists.'); return e }
  const findTest = (id: unknown) => { const t = doc.tests.find((x) => x.id === id); if (!t) throw new TrainingError(404, 'That test no longer exists.'); return t }

  switch (action) {
    case 'saveDraft': {
      const title = str(body.title, LIMITS.title), content = str(body.content, LIMITS.content)
      if (!title || !content) throw new TrainingError(400, 'A title (or question) and content (or answer) are both needed.')
      const v: Version = { title, content, tags: list(body.tags, LIMITS.tags, LIMITS.tag), at: now() }
      const src = body.source as Partial<FileSource> | null | undefined
      if (src && typeof src.name === 'string' && src.name.trim() && Number.isFinite(src.size)) v.source = { name: str(src.name, 200), size: Math.max(0, Math.round(Number(src.size))) }
      if (body.id) { const e = findEntry(body.id); logChange(doc, 'edited draft', 'entry', e.id, label(e), e); e.draft = v }
      else {
        const type = body.type as EntryType
        if (!TYPES.includes(type)) throw new TrainingError(400, 'Unknown entry type.')
        if (doc.entries.length >= LIMITS.entries) throw new TrainingError(400, 'Too many entries.')
        const e: Entry = { id: randomUUID(), type, createdAt: now(), live: null, draft: v }
        doc.entries.push(e); logChange(doc, 'added draft', 'entry', e.id, label(e), null)
      }
      break
    }
    case 'publish': {
      const ids = body.id === '*' ? doc.entries.filter((e) => e.draft).map((e) => e.id) : [body.id]
      if (!ids.length) throw new TrainingError(400, 'There are no drafts to publish.')
      for (const id of ids) { const e = findEntry(id); if (!e.draft) continue; logChange(doc, 'published', 'entry', e.id, label(e), e); e.live = e.draft; e.draft = null }
      break
    }
    case 'discardDraft': { const e = findEntry(body.id); if (!e.live) throw new TrainingError(400, 'This entry has never been published: delete it instead.'); logChange(doc, 'discarded draft', 'entry', e.id, label(e), e); e.draft = null; break }
    case 'unpublish': { const e = findEntry(body.id); logChange(doc, 'unpublished', 'entry', e.id, label(e), e); e.draft = e.draft ?? e.live; e.live = null; break }
    case 'deleteEntry': { const e = findEntry(body.id); logChange(doc, 'deleted', 'entry', e.id, label(e), e); doc.entries = doc.entries.filter((x) => x.id !== e.id); break }
    case 'saveTest': {
      const question = str(body.question, 1000)
      if (!question) throw new TrainingError(400, 'A test needs a question.')
      const handoff = (['yes', 'no', 'any'] as const).find((h) => h === body.handoff) ?? 'any'
      const fields = { question, include: list(body.include, LIMITS.phrases, LIMITS.phrase), exclude: list(body.exclude, LIMITS.phrases, LIMITS.phrase), handoff, notes: str(body.notes, 500), updatedAt: now() }
      if (body.id) { const t = findTest(body.id); logChange(doc, 'edited test', 'test', t.id, t.question.slice(0, 120), t); Object.assign(t, fields) }
      else {
        if (doc.tests.length >= LIMITS.tests) throw new TrainingError(400, 'Too many tests.')
        const t: TestCase = { id: randomUUID(), ...fields }
        doc.tests.push(t); logChange(doc, 'added test', 'test', t.id, t.question.slice(0, 120), null)
      }
      break
    }
    case 'deleteTest': { const t = findTest(body.id); logChange(doc, 'deleted test', 'test', t.id, t.question.slice(0, 120), t); doc.tests = doc.tests.filter((x) => x.id !== t.id); break }
    case 'restore': {
      const h = doc.history.find((x) => x.at === body.at && x.id === body.id)
      if (!h || !h.before) throw new TrainingError(400, 'Nothing to restore for that change.')
      if (h.kind === 'entry') { const b = h.before as Entry; doc.entries = [...doc.entries.filter((x) => x.id !== b.id), structuredClone(b)] }
      else { const b = h.before as TestCase; doc.tests = [...doc.tests.filter((x) => x.id !== b.id), structuredClone(b)] }
      logChange(doc, 'restored', h.kind, h.id, h.label, null)
      break
    }
    case 'import': {
      const data = body.data as Partial<TrainingDoc> | undefined
      if (!data || data.site !== doc.site) throw new TrainingError(400, `This backup is not for the "${doc.site}" site, so it was not imported.`)
      if (!Array.isArray(data.entries) || !Array.isArray(data.tests)) throw new TrainingError(400, 'This is not a training backup file.')
      const ver = (v: unknown): Version | null => {
        const o = v as Partial<Version> | null
        return o && str(o.title, LIMITS.title) && str(o.content, LIMITS.content) ? { title: str(o.title, LIMITS.title), content: str(o.content, LIMITS.content), tags: list(o.tags, LIMITS.tags, LIMITS.tag), at: str(o.at, 40) || now(), ...(o.source && typeof o.source.name === 'string' ? { source: { name: str(o.source.name, 200), size: Number(o.source.size) || 0 } } : {}) } : null
      }
      const entries = data.entries.slice(0, LIMITS.entries).map((e) => ({ id: str(e.id, 60) || randomUUID(), type: TYPES.includes(e.type) ? e.type : 'knowledge' as EntryType, createdAt: str(e.createdAt, 40) || now(), live: ver(e.live), draft: ver(e.draft) })).filter((e) => e.live || e.draft)
      const tests = data.tests.slice(0, LIMITS.tests).map((t) => ({ id: str(t.id, 60) || randomUUID(), question: str(t.question, 1000), include: list(t.include, LIMITS.phrases, LIMITS.phrase), exclude: list(t.exclude, LIMITS.phrases, LIMITS.phrase), handoff: (['yes', 'no', 'any'] as const).find((h) => h === t.handoff) ?? 'any', notes: str(t.notes, 500), updatedAt: str(t.updatedAt, 40) || now() })).filter((t) => t.question)
      logChange(doc, `imported backup (${entries.length} entries, ${tests.length} tests)`, 'all', '*', 'everything', null)
      doc.entries = entries; doc.tests = tests
      break
    }
    default: throw new TrainingError(400, 'Unknown action.')
  }
  doc.rev += 1
  doc.updatedAt = now()
  await save(doc)
  return doc
}

/** The entries in effect: "live" = what visitors get; "draft" = drafts where they exist, otherwise the published version. */
export function activeEntries(doc: TrainingDoc, mode: 'live' | 'draft'): Array<{ type: EntryType; v: Version }> {
  return doc.entries.map((e) => ({ type: e.type, v: mode === 'draft' ? e.draft ?? e.live : e.live })).filter((x): x is { type: EntryType; v: Version } => !!x.v)
}

export function _resetTraining() { memory = null; cache = null }
