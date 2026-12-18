'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CONTENT_MAX, UPLOAD_ACCEPT, UPLOAD_MAX_BYTES } from '@/lib/training-limits'

/**
 * Training page for THIS deployment's site: FAQs, instructions and knowledge (drafts and published), a test chat,
 * the test suite, the website content the assistant has read, and history / backups.
 * Signs in with the deployment's ADMIN_TOKEN, kept only in this browser tab (sessionStorage).
 */

type EntryType = 'faq' | 'instruction' | 'knowledge'
interface FileSource { name: string; size: number }
interface Version { title: string; content: string; tags: string[]; at: string; source?: FileSource }
interface Entry { id: string; type: EntryType; createdAt: string; live: Version | null; draft: Version | null }
interface TestCase { id: string; question: string; include: string[]; exclude: string[]; handoff: 'yes' | 'no' | 'any'; notes: string; updatedAt: string }
interface HistoryItem { at: string; action: string; kind: string; id: string; label: string; before: unknown }
interface Doc { site: string; rev: number; updatedAt: string; entries: Entry[]; tests: TestCase[]; history: HistoryItem[] }
interface TestResult { id: string; pass: boolean; failures: string[]; reply: string; handoff: boolean; mode: 'live' | 'draft'; at: string; ms: number }
interface SiteInfo { id: string; url: string; name: string; leadMode: string }
interface Crawl { builtAt: string; changedAt: string; checkedAt: string; pages: Array<{ url: string; title: string; chars: number }>; chars: number; notes: string[] }

const TYPE_LABEL: Record<EntryType, string> = { faq: 'FAQ', instruction: 'Instruction', knowledge: 'Knowledge' }
const TYPE_PLURAL: Record<EntryType, string> = { faq: 'FAQs', instruction: 'Instructions', knowledge: 'Knowledge' }
const TYPE_ADD: Record<EntryType, string> = { faq: 'FAQ', instruction: 'instruction', knowledge: 'knowledge' }
const TYPE_HELP: Record<EntryType, { title: string; content: string; hint: string }> = {
  faq: { title: 'Question', content: 'Answer', hint: 'A question visitors ask and the exact answer to give. The assistant prefers these answers over anything else.' },
  instruction: { title: 'Name', content: 'Rule', hint: 'How the assistant should behave: tone, what to avoid, when to offer a call. Rules are followed, not quoted.' },
  knowledge: { title: 'Topic', content: 'Details', hint: 'Facts the assistant can use: services, process, platforms, policies. Add anything the website does not say clearly.' },
}
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '-')
const TOKEN_KEY = 'gm-admin-token'

class ApiError extends Error { constructor(readonly status: number, message: string) { super(message) } }

export default function AdminPage() {
  const [token, setToken] = useState('')
  const [ready, setReady] = useState(false)
  const [site, setSite] = useState<SiteInfo | null>(null)
  const [storage, setStorage] = useState<{ kind: string; canSave: boolean }>({ kind: '', canSave: true })
  const [doc, setDoc] = useState<Doc | null>(null)
  const [results, setResults] = useState<Record<string, TestResult>>({})
  const [tab, setTab] = useState<'knowledge' | 'profile' | 'chat' | 'tests' | 'website' | 'install' | 'history'>('knowledge')
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const say = useCallback((text: string, bad = false) => { setToast({ text, bad }); window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 4200) }, [])

  const api = useCallback(async <T,>(path: string, body?: unknown, tk = token): Promise<T> => {
    const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tk}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' })
    if (r.status === 404 && path.startsWith('/api/admin/training')) throw new ApiError(401, 'That admin token is not right for this site.')
    const isJson = (r.headers.get('content-type') ?? '').includes('json')
    const data = isJson ? await r.json() : await r.text()
    if (!r.ok) throw new ApiError(r.status, (isJson && (data as { error?: string }).error) || `Request failed (${r.status}).`)
    return data as T
  }, [token])

  const reload = useCallback(async (tk = token) => {
    const d = await api<{ site: SiteInfo; storage: string; canSave: boolean; doc: Doc; results: Record<string, TestResult> }>('/api/admin/training', undefined, tk)
    setSite(d.site); setStorage({ kind: d.storage, canSave: d.canSave }); setDoc(d.doc); setResults(d.results)
  }, [api, token])

  useEffect(() => {
    const saved = sessionStorage.getItem(TOKEN_KEY) ?? ''
    if (!saved) { setReady(true); return }
    setToken(saved)
    reload(saved).catch(() => { sessionStorage.removeItem(TOKEN_KEY); setToken('') }).finally(() => setReady(true))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /** Sends one training change; a conflict reloads the latest version so nothing is overwritten. */
  const act = useCallback(async (body: Record<string, unknown>, done?: string) => {
    if (!doc) return false
    setBusy(true)
    try {
      const r = await api<{ doc: Doc }>('/api/admin/training', { ...body, rev: doc.rev })
      setDoc(r.doc)
      if (done) say(done)
      return true
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) await reload().catch(() => {})
      say((e as Error).message, true)
      return false
    } finally { setBusy(false) }
  }, [api, doc, reload, say])

  if (!ready) return <Shell><div className="center muted">Loading...</div></Shell>
  if (!site || !doc) return <Shell><Login onLogin={async (tk) => { await reload(tk); sessionStorage.setItem(TOKEN_KEY, tk); setToken(tk) }} /></Shell>

  const drafts = doc.entries.filter((e) => e.draft).length
  return (
    <Shell>
      <header className="top"><div className="wrap top-in">
        <div className="brand"><span className="logo-chip"><img src="/brand/gm-logo.png" alt="Gracious Marketing" width={150} height={38} /></span><div><div className="brand-name">Assistant training</div><div className="brand-sub">{site.name}</div></div></div>
        <div className="site-pill" title="This page only ever shows and changes this site's assistant.">
          <span className="dot" /> {site.id} · <a href={site.url} target="_blank" rel="noreferrer">{site.url.replace(/^https:\/\//, '')}</a>
        </div>
        <button className="ghost light" onClick={() => { sessionStorage.removeItem(TOKEN_KEY); setToken(''); setSite(null); setDoc(null) }}>Sign out</button>
      </div></header>
      <div className="wrap">
      {!storage.canSave && <div className="banner bad">Changes cannot be saved: this deployment has no Upstash Redis. Add it in Vercel → Storage, then redeploy.</div>}
      {storage.kind === 'memory' && storage.canSave && <div className="banner">Local mode: changes are kept in memory and lost when the server restarts.</div>}
      </div>
      <nav className="tabs"><div className="wrap tabs-in">
        {([['knowledge', `Knowledge${drafts ? ` · ${drafts} draft${drafts > 1 ? 's' : ''}` : ''}`], ['profile', 'Name & greeting'], ['chat', 'Test chat'], ['tests', 'Tests'], ['website', 'Website content'], ['install', 'Install on website'], ['history', 'History & backup']] as const).map(([k, l]) => (
          <button key={k} className={tab === k ? 'tab on' : 'tab'} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div></nav>
      <main className="body">
        {tab === 'knowledge' && <KnowledgeTab doc={doc} act={act} busy={busy} />}
        {tab === 'chat' && <ChatTab api={api} hasDrafts={drafts > 0} />}
        {tab === 'tests' && <TestsTab doc={doc} results={results} setResults={setResults} act={act} api={api} busy={busy} hasDrafts={drafts > 0} say={say} />}
        {tab === 'website' && <WebsiteTab api={api} say={say} siteUrl={site.url} />}
        {tab === 'profile' && <ProfileTab api={api} say={say} canSave={storage.canSave} />}
        {tab === 'install' && <InstallTab api={api} say={say} siteUrl={site.url} canSave={storage.canSave} />}
        {tab === 'history' && <HistoryTab doc={doc} act={act} busy={busy} say={say} />}
      </main>
      {toast && <div className={toast.bad ? 'toast bad' : 'toast'} role="status">{toast.text}</div>}
    </Shell>
  )
}

function Login({ onLogin }: { onLogin: (token: string) => Promise<void> }) {
  const [v, setV] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form className="login" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await onLogin(v.trim()) } catch (x) { setErr((x as Error).message) } finally { setBusy(false) } }}>
      <img src="/brand/gm-logo.png" alt="Gracious Marketing" width={240} height={61} />
      <h1>Assistant training</h1>
      <p className="muted">Sign in with this deployment&apos;s <code>ADMIN_TOKEN</code>. Each website has its own token and its own training data.</p>
      <input type="password" autoFocus placeholder="Admin token" value={v} onChange={(e) => setV(e.target.value)} />
      {err && <div className="err">{err}</div>}
      <button className="primary" disabled={busy || v.trim().length < 8}>{busy ? 'Checking...' : 'Sign in'}</button>
    </form>
  )
}

/* ------------------------------------------------------------------ knowledge */
type Act = (body: Record<string, unknown>, done?: string) => Promise<boolean>

function KnowledgeTab({ doc, act, busy }: { doc: Doc; act: Act; busy: boolean }) {
  const [filter, setFilter] = useState<EntryType | 'all'>('all')
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<{ id?: string; type: EntryType } | null>(null)
  const list = useMemo(() => doc.entries
    .filter((e) => filter === 'all' || e.type === filter)
    .filter((e) => { const v = e.draft ?? e.live; return !q || `${v?.title} ${v?.content} ${v?.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase()) })
    .sort((a, b) => Number(!!b.draft) - Number(!!a.draft) || ((b.draft ?? b.live)?.at ?? '').localeCompare((a.draft ?? a.live)?.at ?? '')), [doc.entries, filter, q])
  const drafts = doc.entries.filter((e) => e.draft).length
  const count = (t: EntryType) => doc.entries.filter((e) => e.type === t).length
  const liveChars = doc.entries.reduce((n, e) => n + (e.live ? e.live.title.length + e.live.content.length : 0), 0)

  return (
    <section>
      <div className="intro">
        <p>What this site&apos;s assistant knows, on top of the website itself. New entries and changes start as <b>drafts</b>: try them in <i>Test chat</i> or <i>Tests</i>, then <b>publish</b> to make them live for visitors. You can type an entry or upload a file (up to 25 MB) to fill it in.</p>
        <p className="small">Published entries: {num(liveChars)} characters, about {num(Math.ceil(liveChars / 4))} tokens sent with each question (cached, so repeat questions cost about a tenth).</p>
      </div>
      <div className="bar">
        <div className="seg">
          <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All {doc.entries.length}</button>
          {(['faq', 'instruction', 'knowledge'] as const).map((t) => <button key={t} className={filter === t ? 'on' : ''} onClick={() => setFilter(t)}>{TYPE_PLURAL[t]} {count(t)}</button>)}
        </div>
        <input className="search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="grow" />
        <button className="primary" disabled={busy || !drafts} onClick={() => act({ action: 'publish', id: '*' }, `Published ${drafts} draft${drafts > 1 ? 's' : ''}. Visitors get them now.`)}>Publish all drafts{drafts ? ` (${drafts})` : ''}</button>
      </div>
      <div className="adds">
        {(['faq', 'instruction', 'knowledge'] as const).map((t) => <button key={t} className="ghost" onClick={() => setEditing({ type: t })}>+ Add {TYPE_ADD[t]}</button>)}
      </div>
      {editing && !editing.id && <EntryEditor type={editing.type} onCancel={() => setEditing(null)} onSave={async (v) => { if (await act({ action: 'saveDraft', type: editing.type, ...v }, 'Saved as a draft.')) setEditing(null) }} busy={busy} />}
      {!list.length && <div className="empty">Nothing here yet.</div>}
      <div className="cards">
        {list.map((e) => {
          const v = (e.draft ?? e.live)!
          const status = e.draft && e.live ? 'Published · unpublished changes' : e.draft ? 'Draft' : 'Published'
          if (editing?.id === e.id) return <EntryEditor key={e.id} type={e.type} initial={v} onCancel={() => setEditing(null)} busy={busy} onSave={async (nv) => { if (await act({ action: 'saveDraft', id: e.id, ...nv }, 'Saved as a draft. Publish it to make it live.')) setEditing(null) }} />
          return (
            <article key={e.id} className={`card ${e.draft ? 'is-draft' : ''}`}>
              <div className="card-head">
                <span className={`type t-${e.type}`}>{TYPE_LABEL[e.type]}</span>
                <span className={`status ${e.draft ? 's-draft' : 's-live'}`}>{status}</span>
                <span className="muted small">{fmt(v.at)}</span>
              </div>
              <h3>{v.title}</h3>
              {v.source && <div className="file-chip small" title="The text came from this uploaded file">📄 {v.source.name} · {mb(v.source.size)}</div>}
              {v.content.length > 1200 ? <details className="long"><summary><p className="content">{v.content.slice(0, 600)}…</p><span className="more"><span className="show">Show all {num(v.content.length)} characters</span><span className="hide">Show less</span></span></summary><p className="content">{v.content}</p></details> : <p className="content">{v.content}</p>}
              {e.draft && e.live && e.live.content !== e.draft.content && <details className="was"><summary>Published version</summary><b>{e.live.title}</b><p>{e.live.content}</p></details>}
              {v.tags.length > 0 && <div className="tags">{v.tags.map((t) => <span key={t}>{t}</span>)}</div>}
              <div className="actions">
                <button className="ghost" onClick={() => setEditing({ id: e.id, type: e.type })}>Edit</button>
                {e.draft && <button className="primary sm" disabled={busy} onClick={() => act({ action: 'publish', id: e.id }, 'Published. Visitors get it now.')}>Publish</button>}
                {e.draft && e.live && <button className="ghost" disabled={busy} onClick={() => act({ action: 'discardDraft', id: e.id }, 'Changes discarded.')}>Discard changes</button>}
                {e.live && <button className="ghost" disabled={busy} onClick={() => act({ action: 'unpublish', id: e.id }, 'Unpublished: kept as a draft.')}>Unpublish</button>}
                <button className="ghost danger" disabled={busy} onClick={() => { if (confirm(`Delete "${v.title}"? You can restore it from History.`)) act({ action: 'deleteEntry', id: e.id }, 'Deleted. Restore it from History if needed.') }}>Delete</button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}

const mb = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
const num = (n: number) => n.toLocaleString('en-US')

type EditorValue = { title: string; content: string; tags: string[]; source: FileSource | null }

function EntryEditor({ type, initial, onSave, onCancel, busy }: { type: EntryType; initial?: Version; onSave: (v: EditorValue) => void; onCancel: () => void; busy: boolean }) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [content, setContent] = useState(initial?.content ?? '')
  const [tags, setTags] = useState(initial?.tags.join(', ') ?? '')
  const [source, setSource] = useState<FileSource | null>(initial?.source ?? null)
  const [upload, setUpload] = useState<{ state: 'reading' | 'ok' | 'error'; msg: string } | null>(null)
  const [drag, setDrag] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const h = TYPE_HELP[type]

  const readFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > UPLOAD_MAX_BYTES) { setUpload({ state: 'error', msg: `"${file.name}" is ${mb(file.size)}. Files can be up to 25 MB.` }); return }
    setUpload({ state: 'reading', msg: `Reading "${file.name}"…` })
    try {
      const { readFileText } = await import('@/lib/file-text')
      const { text, pages } = await readFileText(file)
      const joined = content.trim() ? `${content.trim()}\n\n${text}` : text
      const cut = joined.length > CONTENT_MAX
      setContent(cut ? joined.slice(0, CONTENT_MAX) : joined)
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 300))
      setSource((prev) => content.trim() && prev && prev.name !== file.name ? { name: `${prev.name}, ${file.name}`.slice(0, 200), size: prev.size + file.size } : { name: file.name, size: file.size })
      setUpload({ state: cut ? 'error' : 'ok', msg: `${content.trim() ? 'Added' : 'Read'} ${num(text.length)} characters from "${file.name}"${pages ? ` (${pages} ${file.name.toLowerCase().endsWith('.pptx') ? 'slides' : 'pages'})` : ''}.${cut ? ` That's more than one entry can hold, so it was cut at ${num(CONTENT_MAX)} characters: split the rest into another entry.` : ' Check it below, then save.'}` })
    } catch (e) {
      setUpload({ state: 'error', msg: e instanceof Error ? e.message : 'The file could not be read.' })
    } finally { if (fileRef.current) fileRef.current.value = '' }
  }

  const long = content.length > 20_000
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); onSave({ title, content, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), source }) }}>
      <div className="editor-head"><span className={`type t-${type}`}>{TYPE_LABEL[type]}</span><span className="muted small">{h.hint}</span></div>
      <div className={`drop ${drag ? 'on' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); void readFile(e.dataTransfer.files[0]) }}>
        <input ref={fileRef} type="file" accept={UPLOAD_ACCEPT} hidden onChange={(e) => void readFile(e.target.files?.[0])} />
        <button type="button" className="ghost" disabled={upload?.state === 'reading'} onClick={() => fileRef.current?.click()}>{upload?.state === 'reading' ? 'Reading…' : 'Upload file'}</button>
        <span className="muted small">or drop a file here. PDF, Word (.docx), PowerPoint (.pptx), text, CSV, HTML or JSON, up to 25 MB. Its text fills in the {h.content.toLowerCase()} below; the file itself isn&apos;t stored.</span>
      </div>
      {upload && <div className={`upload-msg ${upload.state}`} role="status">{upload.msg}</div>}
      <label>{h.title}<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} autoFocus /></label>
      <label>
        <span className="label-row">{h.content}<span className={`muted small count ${long ? 'warn' : ''}`}>{num(content.length)} / {num(CONTENT_MAX)}</span></span>
        <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={type === 'knowledge' || content.length > 2000 ? 10 : 4} maxLength={CONTENT_MAX} />
      </label>
      {long && <div className="muted small">Long entries are sent with every question once published, which makes answers a little slower and costlier. Keep only what visitors need.</div>}
      {source && <div className="source-row muted small"><span className="file-chip" title="The text came from this file">📄 {source.name} · {mb(source.size)}</span><button type="button" className="link" onClick={() => setSource(null)}>Remove file label</button></div>}
      <label><span>Tags <span className="muted">(optional, comma separated)</span></span><input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
      <div className="actions"><button className="primary" disabled={busy || upload?.state === 'reading' || !title.trim() || !content.trim()}>Save draft</button><button type="button" className="ghost" onClick={onCancel}>Cancel</button></div>
    </form>
  )
}

/* ------------------------------------------------------------------ test chat */
type Api = <T>(path: string, body?: unknown) => Promise<T>

function ChatTab({ api, hasDrafts }: { api: Api; hasDrafts: boolean }) {
  const [mode, setMode] = useState<'draft' | 'live'>('draft')
  const [msgs, setMsgs] = useState<Array<{ role: 'user' | 'assistant'; content: string; handoff?: boolean; error?: boolean }>>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [msgs])
  const send = async () => {
    const t = text.trim(); if (!t || busy) return
    const history = msgs.filter((m) => !m.error).map(({ role, content }) => ({ role, content }))
    setMsgs((m) => [...m, { role: 'user', content: t }]); setText(''); setBusy(true)
    try {
      const r = await api<{ reply: string; handoff: boolean }>('/api/admin/chat', { message: t, history, mode })
      setMsgs((m) => [...m, { role: 'assistant', content: r.reply, handoff: r.handoff }])
    } catch (e) { setMsgs((m) => [...m, { role: 'assistant', content: (e as Error).message, error: true }]) } finally { setBusy(false) }
  }
  return (
    <section className="chat-wrap">
      <div className="bar">
        <ModeSwitch mode={mode} setMode={setMode} hasDrafts={hasDrafts} />
        <div className="grow" />
        <button className="ghost" onClick={() => setMsgs([])} disabled={!msgs.length}>New conversation</button>
      </div>
      <div className="chat">
        {!msgs.length && <div className="empty">Ask what a visitor would ask. {mode === 'draft' ? 'Drafts are included, so you can check changes before publishing.' : 'Only published knowledge is used: exactly what visitors get.'}</div>}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role} ${m.error ? 'error' : ''}`}>
            <div className="bubble">{m.content}</div>
            {m.handoff && <div className="note">The contact form would appear here for the visitor.</div>}
          </div>
        ))}
        {busy && <div className="msg assistant"><div className="bubble typing"><i /><i /><i /></div></div>}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void send() }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a visitor's question..." maxLength={2000} />
        <button className="primary" disabled={busy || !text.trim()}>Send</button>
      </form>
    </section>
  )
}

function ModeSwitch({ mode, setMode, hasDrafts }: { mode: 'draft' | 'live'; setMode: (m: 'draft' | 'live') => void; hasDrafts: boolean }) {
  return (
    <div className="seg" title="Drafts: includes unpublished changes. Published: exactly what visitors get.">
      <button className={mode === 'draft' ? 'on' : ''} onClick={() => setMode('draft')}>With drafts{hasDrafts ? '' : ' (none)'}</button>
      <button className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Published only</button>
    </div>
  )
}

/* ------------------------------------------------------------------ tests */
function TestsTab({ doc, results, setResults, act, api, busy, hasDrafts, say }: { doc: Doc; results: Record<string, TestResult>; setResults: (f: (r: Record<string, TestResult>) => Record<string, TestResult>) => void; act: Act; api: Api; busy: boolean; hasDrafts: boolean; say: (t: string, bad?: boolean) => void }) {
  const [mode, setMode] = useState<'draft' | 'live'>('draft')
  const [editing, setEditing] = useState<string | null>(null)   // test id, or "new"
  const [running, setRunning] = useState<Record<string, boolean>>({})
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const stop = useRef(false)

  const runOne = async (id: string) => {
    setRunning((r) => ({ ...r, [id]: true }))
    try { const r = await api<TestResult>('/api/admin/tests/run', { id, mode }); setResults((all) => ({ ...all, [id]: r })); return r }
    catch (e) { say((e as Error).message, true); return null }
    finally { setRunning((r) => ({ ...r, [id]: false })) }
  }
  const runAll = async () => {
    stop.current = false
    const ids = doc.tests.map((t) => t.id)
    let pass = 0, done = 0
    setProgress({ done: 0, total: ids.length })
    for (let i = 0; i < ids.length && !stop.current; i += 2) {      // two at a time: quick, and gentle on the API's rate limits
      const rs = await Promise.all(ids.slice(i, i + 2).map(runOne))
      done += rs.length; pass += rs.filter((r) => r?.pass).length
      setProgress({ done, total: ids.length })
    }
    setProgress(null)
    say(`${pass} of ${done} tests passed (${mode === 'draft' ? 'with drafts' : 'published only'}).`, pass !== done)
  }
  const shown = doc.tests.map((t) => ({ t, r: results[t.id] }))
  const passed = shown.filter((x) => x.r?.pass).length, failed = shown.filter((x) => x.r && !x.r.pass).length

  return (
    <section>
      <div className="intro"><p>Questions with the answers you expect. Run them after changing knowledge to check nothing broke. A test passes when the reply contains every <b>must include</b> phrase (use <code>a | b</code> for either), none of the <b>must not include</b> phrases, and shows the contact form when expected.</p></div>
      <div className="bar">
        <ModeSwitch mode={mode} setMode={setMode} hasDrafts={hasDrafts} />
        <span className="muted small">{passed} passed · {failed} failed · {doc.tests.length - passed - failed} not run</span>
        <div className="grow" />
        <button className="ghost" onClick={() => setEditing('new')}>+ Add test</button>
        {progress ? <button className="ghost" onClick={() => { stop.current = true }}>Stop ({progress.done}/{progress.total})</button>
          : <button className="primary" disabled={!doc.tests.length} onClick={runAll}>Run all tests</button>}
      </div>
      {editing === 'new' && <TestEditor busy={busy} onCancel={() => setEditing(null)} onSave={async (v) => { if (await act({ action: 'saveTest', ...v }, 'Test added.')) setEditing(null) }} />}
      {!doc.tests.length && <div className="empty">No tests yet.</div>}
      <div className="cards">
        {shown.map(({ t, r }) => editing === t.id
          ? <TestEditor key={t.id} initial={t} busy={busy} onCancel={() => setEditing(null)} onSave={async (v) => { if (await act({ action: 'saveTest', id: t.id, ...v }, 'Test saved.')) setEditing(null) }} />
          : (
            <article key={t.id} className={`card test ${r ? (r.pass ? 'pass' : 'fail') : ''}`}>
              <div className="card-head">
                <span className={`status ${r ? (r.pass ? 's-live' : 's-fail') : 's-none'}`}>{running[t.id] ? 'Running...' : r ? (r.pass ? 'Passed' : 'Failed') : 'Not run'}</span>
                {r && <span className="muted small">{r.mode === 'draft' ? 'with drafts' : 'published'} · {fmt(r.at)} · {(r.ms / 1000).toFixed(1)}s</span>}
              </div>
              <h3>{t.question}</h3>
              <div className="expect">
                {t.include.length > 0 && <span>Must include: {t.include.map((x) => <code key={x}>{x}</code>)}</span>}
                {t.exclude.length > 0 && <span>Must not include: {t.exclude.map((x) => <code key={x}>{x}</code>)}</span>}
                {t.handoff !== 'any' && <span>Contact form: <code>{t.handoff === 'yes' ? 'shown' : 'not shown'}</code></span>}
              </div>
              {t.notes && <p className="muted small">{t.notes}</p>}
              {r && !r.pass && <ul className="failures">{r.failures.map((f) => <li key={f}>{f}</li>)}</ul>}
              {r && <details className="was"><summary>Reply</summary><p>{r.reply}</p></details>}
              <div className="actions">
                <button className="primary sm" disabled={!!running[t.id] || !!progress} onClick={() => runOne(t.id)}>Run</button>
                <button className="ghost" onClick={() => setEditing(t.id)}>Edit</button>
                <button className="ghost danger" disabled={busy} onClick={() => { if (confirm('Delete this test?')) act({ action: 'deleteTest', id: t.id }, 'Test deleted.') }}>Delete</button>
              </div>
            </article>
          ))}
      </div>
    </section>
  )
}

function TestEditor({ initial, onSave, onCancel, busy }: { initial?: TestCase; onSave: (v: Record<string, unknown>) => void; onCancel: () => void; busy: boolean }) {
  const [question, setQuestion] = useState(initial?.question ?? '')
  const [include, setInclude] = useState(initial?.include.join('\n') ?? '')
  const [exclude, setExclude] = useState(initial?.exclude.join('\n') ?? '')
  const [handoff, setHandoff] = useState(initial?.handoff ?? 'any')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); onSave({ question, include: lines(include), exclude: lines(exclude), handoff, notes }) }}>
      <label>Visitor&apos;s question<input value={question} onChange={(e) => setQuestion(e.target.value)} autoFocus maxLength={1000} /></label>
      <div className="two">
        <label>Must include <span className="muted">(one per line; <code>a | b</code> = either)</span><textarea rows={3} value={include} onChange={(e) => setInclude(e.target.value)} /></label>
        <label>Must not include <span className="muted">(one per line)</span><textarea rows={3} value={exclude} onChange={(e) => setExclude(e.target.value)} /></label>
      </div>
      <div className="two">
        <label>Contact form
          <select value={handoff} onChange={(e) => setHandoff(e.target.value as 'yes' | 'no' | 'any')}>
            <option value="any">Don&apos;t check</option><option value="yes">Must be shown</option><option value="no">Must not be shown</option>
          </select>
        </label>
        <label>Notes <span className="muted">(optional)</span><input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></label>
      </div>
      <div className="actions"><button className="primary" disabled={busy || !question.trim()}>Save test</button><button type="button" className="ghost" onClick={onCancel}>Cancel</button></div>
    </form>
  )
}

/* ------------------------------------------------------------------ website */
function WebsiteTab({ api, say, siteUrl }: { api: Api; say: (t: string, bad?: boolean) => void; siteUrl: string }) {
  const [crawl, setCrawl] = useState<Crawl | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState<string | null>(null)
  useEffect(() => { api<{ crawl: Crawl | null }>('/api/knowledge').then((r) => setCrawl(r.crawl)).catch((e) => { setCrawl(null); say((e as Error).message, true) }) }, [api, say])
  const read = async () => {
    setBusy(true)
    try { const r = await api<{ crawl: Crawl }>('/api/knowledge', {}); setCrawl(r.crawl); setText(null); say(`Read ${r.crawl.pages.length} pages.`) }
    catch (e) { say((e as Error).message, true) } finally { setBusy(false) }
  }
  const check = async () => {
    setBusy(true)
    try {
      const r = await api<{ changed: boolean; reread: boolean; crawl: Crawl | null }>('/api/knowledge?check=1', {})
      setCrawl(r.crawl); setText(null)
      say(r.changed ? `The website changed: read ${r.crawl?.pages.length ?? 0} pages again.` : r.reread ? 'Read the website again; no content changed.' : 'No changes found on the website.')
    } catch (e) { say((e as Error).message, true) } finally { setBusy(false) }
  }
  return (
    <section>
      <div className="intro"><p>The assistant reads <a href={siteUrl} target="_blank" rel="noreferrer">{siteUrl}</a>, and only that site. Every 30 minutes (when people are using the assistant) it quickly checks the sitemap and homepage for changes, and reads the whole site again only when something changed; it also re-reads once a day. This uses no AI credits. Click "Read the website now" to pick up a change immediately. If a fact is missing below (for example, a page built with JavaScript), add it as a Knowledge entry.</p></div>
      <div className="bar">
        <span className="muted small">{crawl === undefined ? 'Loading...' : crawl ? `Last read ${fmt(crawl.builtAt)} · last changed ${fmt(crawl.changedAt)} · last checked ${fmt(crawl.checkedAt)} · ${crawl.pages.length} pages · ${crawl.chars.toLocaleString()} characters` : 'Not read yet.'}</span>
        <div className="grow" />
        {crawl && <button className="ghost" onClick={async () => { try { setText(text === null ? await api<string>('/api/knowledge?text=1') : null) } catch (e) { say((e as Error).message, true) } }}>{text === null ? 'Show the text the assistant reads' : 'Hide text'}</button>}
        {crawl && <button className="ghost" disabled={busy} onClick={check}>Check for changes</button>}
        <button className="primary" disabled={busy} onClick={read}>{busy ? 'Reading the website...' : 'Read the website now'}</button>
      </div>
      {crawl && crawl.notes.length > 0 && <div className="banner"><b>Notes</b><ul>{crawl.notes.map((n) => <li key={n}>{n}</li>)}</ul></div>}
      {text !== null && <pre className="raw">{text}</pre>}
      {crawl && (
        <table className="pages">
          <thead><tr><th>Page</th><th>Address</th><th className="num">Characters</th></tr></thead>
          <tbody>{crawl.pages.map((p) => <tr key={p.url}><td>{p.title || '(no title)'}</td><td><a href={p.url} target="_blank" rel="noreferrer">{p.url.replace(/^https:\/\/[^/]+/, '') || '/'}</a></td><td className="num">{p.chars.toLocaleString()}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ install on website */
interface KeyInfo { key: string; source: 'environment' | 'generated'; createdAt?: string; previous?: string; previousUntil?: string; allowedDomains: string[] }
/* ------------------------------------------------------------------ name & greeting */
interface Profile { agentName: string; companyName: string; greeting: string }
interface ProfileInfo { profile: Profile; defaults: Profile; updatedAt?: string; limits: { agentName: number; companyName: number; greetingText: number } }

const htmlText = (html: string) => { if (typeof document === 'undefined') return html; const d = document.createElement('div'); d.innerHTML = html.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li)>/gi, ' '); return (d.textContent ?? '').replace(/\s+/g, ' ').trim() }

function ProfileTab({ api, say, canSave }: { api: Api; say: (t: string, bad?: boolean) => void; canSave: boolean }) {
  const [info, setInfo] = useState<ProfileInfo | null | undefined>(undefined)
  const [agentName, setAgentName] = useState('')
  const [companyName, setCompanyName] = useState('')
  const [greeting, setGreeting] = useState('')
  const [busy, setBusy] = useState(false)
  const editor = useRef<HTMLDivElement>(null)
  const load = useCallback((i: ProfileInfo) => {
    setInfo(i); setAgentName(i.profile.agentName); setCompanyName(i.profile.companyName); setGreeting(i.profile.greeting)
    if (editor.current) editor.current.innerHTML = i.profile.greeting
  }, [])
  useEffect(() => { api<ProfileInfo>('/api/admin/profile').then(load).catch((e) => { setInfo(null); say((e as Error).message, true) }) }, [api, say, load])
  useEffect(() => { if (info && editor.current && !editor.current.innerHTML) editor.current.innerHTML = greeting }, [info, greeting])

  const exec = (cmd: string, value?: string) => { editor.current?.focus(); document.execCommand(cmd, false, value); setGreeting(editor.current?.innerHTML ?? '') }
  const addLink = () => {
    const url = window.prompt('Link address (https://…, mailto:… or tel:…)', 'https://')
    if (!url) return
    if (!/^(https?:\/\/|mailto:|tel:)/i.test(url.trim())) { say('Links must start with https://, http://, mailto: or tel:', true); return }
    exec('createLink', url.trim())
  }
  const save = async (body: Profile, msg: string) => {
    setBusy(true)
    try { load(await api<ProfileInfo>('/api/admin/profile', body)); say(msg) }
    catch (e) { say((e as Error).message, true) } finally { setBusy(false) }
  }
  const textLen = htmlText(greeting).length
  const max = info?.limits.greetingText ?? 600
  const tools: Array<[string, string, () => void, string]> = [
    ['B', 'Bold', () => exec('bold'), 'b'], ['I', 'Italic', () => exec('italic'), 'i'], ['U', 'Underline', () => exec('underline'), 'u'],
    ['• List', 'Bulleted list', () => exec('insertUnorderedList'), ''], ['1. List', 'Numbered list', () => exec('insertOrderedList'), ''],
    ['Link', 'Add a link to the selected text', addLink, ''], ['Unlink', 'Remove the link', () => exec('unlink'), ''], ['Clear', 'Remove formatting from the selected text', () => exec('removeFormat'), ''],
  ]
  return (
    <section>
      <div className="intro"><p>What visitors see at the top of the chat and the first message they get. Changes show on your website within about 30 seconds of saving; no new script is needed. Leave a field empty to go back to its default.</p></div>
      {info === undefined && <p className="muted">Loading...</p>}
      {info && (
        <div className="profile-grid">
          <form className="editor profile-form" onSubmit={(e) => { e.preventDefault(); void save({ agentName, companyName, greeting: editor.current?.innerHTML ?? greeting }, 'Saved. The assistant uses it on your website within about 30 seconds.') }}>
            <label>Agent name <span className="muted">(the chat header&apos;s title; the assistant also uses it as its own name)</span>
              <input value={agentName} maxLength={info.limits.agentName} placeholder={info.defaults.agentName} onChange={(e) => setAgentName(e.target.value)} /></label>
            <label>Company name <span className="muted">(the line under the agent name)</span>
              <input value={companyName} maxLength={info.limits.companyName} placeholder={info.defaults.companyName} onChange={(e) => setCompanyName(e.target.value)} /></label>
            <div className="field">
              <span className="label-row"><b>Greeting</b><span className={`muted small count ${textLen > max ? 'warn' : ''}`}>{textLen} / {max}</span></span>
              <div className="rte">
                <div className="rte-bar" role="toolbar" aria-label="Formatting">
                  {tools.map(([label, title, fn, cls]) => <button key={title} type="button" className={`rte-btn ${cls}`} title={title} aria-label={title} onMouseDown={(e) => { e.preventDefault(); fn() }}>{label}</button>)}
                </div>
                <div ref={editor} className="rte-area" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Greeting"
                  onInput={(e) => setGreeting((e.target as HTMLDivElement).innerHTML)}
                  onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); setGreeting(editor.current?.innerHTML ?? '') }} />
              </div>
              <span className="muted small">Select text, then use the buttons. Ctrl/Cmd+B and Ctrl/Cmd+I work too. In voice mode the greeting is read out without formatting.</span>
            </div>
            <div className="actions">
              <button className="primary" disabled={busy || !canSave || textLen > max}>Save</button>
              <button type="button" className="ghost" disabled={busy || !canSave} onClick={() => { if (confirm('Go back to the default name, company name and greeting?')) void save({ agentName: '', companyName: '', greeting: '' }, 'Back to the defaults.') }}>Reset to defaults</button>
              {info.updatedAt && <span className="muted small">Last saved {fmt(info.updatedAt)}</span>}
            </div>
          </form>
          <div className="preview">
            <div className="muted small preview-label">Preview</div>
            <div className="pv-widget">
              <div className="pv-head">
                <span className="pv-logo"><img src="/brand/gm-logo.png" alt="" /></span>
                <div className="pv-text"><div className="pv-name">{agentName.trim() || info.defaults.agentName}</div><div className="pv-sub">{companyName.trim() || info.defaults.companyName}</div></div>
              </div>
              <div className="pv-body">
                <div className="pv-msg"><img className="pv-avatar" src="/brand/gm-mark.png" alt="" /><div className="pv-bubble" dangerouslySetInnerHTML={{ __html: greeting.trim() ? greeting : info.defaults.greeting }} /></div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

function InstallTab({ api, say, siteUrl, canSave }: { api: Api; say: (t: string, bad?: boolean) => void; siteUrl: string; canSave: boolean }) {
  const [info, setInfo] = useState<KeyInfo | null | undefined>(undefined)
  const [kind, setKind] = useState<'html' | 'next'>('html')
  const [grace, setGrace] = useState('7')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api<KeyInfo>('/api/admin/widget').then(setInfo).catch((e) => { setInfo(null); say((e as Error).message, true) }) }, [api, say])
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const code = !info?.key ? '' : kind === 'html'
    ? `<script src="${origin}/voice-widget.js" data-key="${info.key}" async></script>`
    : `import Script from 'next/script'\n\n// inside <body> of app/layout.tsx, after {children}:\n<Script\n  src="${origin}/voice-widget.js"\n  data-key="${info.key}"\n  strategy="afterInteractive"\n/>`
  const copy = async () => { try { await navigator.clipboard.writeText(code); say('Copied.') } catch { say('Copy failed: select the code and copy it.', true) } }
  const regenerate = async () => {
    const days = Number(grace)
    if (!window.confirm(days > 0
      ? `Make a new key? The current script keeps working for ${days} day${days > 1 ? 's' : ''}; after that only the new script works.`
      : 'Make a new key? The current script on your website STOPS working immediately, until you replace it with the new one.')) return
    setBusy(true)
    try { setInfo(await api<KeyInfo>('/api/admin/widget', { action: 'regenerate', graceDays: days })); say('New key made. Copy the new script and put it on your website.') }
    catch (e) { say((e as Error).message, true) } finally { setBusy(false) }
  }
  return (
    <section>
      <div className="intro">
        <p>Add this script to every page of <a href={siteUrl} target="_blank" rel="noreferrer">{siteUrl}</a>, just before <code>&lt;/body&gt;</code>. The key is public: it only works on this site&apos;s own domain{info?.allowedDomains?.length ? ` (${info.allowedDomains.join(', ')})` : ''}.</p>
      </div>
      {info === undefined && <p className="muted">Loading...</p>}
      {info && !info.key && <div className="banner bad">No key yet: set WIDGET_KEY in Vercel (Settings → Environment Variables) and redeploy, or generate one below.</div>}
      {info?.key && (
        <>
          <div className="bar">
            <button className={kind === 'html' ? 'primary' : 'ghost'} onClick={() => setKind('html')}>HTML / WordPress</button>
            <button className={kind === 'next' ? 'primary' : 'ghost'} onClick={() => setKind('next')}>Next.js</button>
            <div className="grow" />
            <button className="ghost" onClick={copy}>Copy</button>
          </div>
          <pre className="raw">{code}</pre>
          <p className="muted small">Key {info.source === 'generated' ? `generated ${fmt(info.createdAt)}` : 'from WIDGET_KEY (Vercel settings)'}.{kind === 'next' ? ' For a Next.js site you can also put the key in NEXT_PUBLIC_ASSISTANT_KEY and rebuild.' : ''}</p>
          {info.previous && <div className="banner" style={{ margin: "0 0 14px" }}>The previous key still works until {fmt(info.previousUntil)}. Replace the script on your website before then.</div>}
        </>
      )}
      <h3>Generate a new key</h3>
      <p className="muted">Use this if the script was copied to a site where it shouldn&apos;t be, or to rotate the key. You then replace the script on your website with the new one.{info?.source === 'environment' ? ' From then on the generated key is used instead of WIDGET_KEY.' : ''}</p>
      <div className="bar">
        <label className="small">Keep the current script working for&nbsp;
          <select value={grace} onChange={(e) => setGrace(e.target.value)} style={{ width: 'auto' }}>
            <option value="0">no time (stop now)</option><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option>
          </select>
        </label>
        <div className="grow" />
        <button className="primary" disabled={busy || !canSave} onClick={regenerate}>{busy ? 'Generating...' : 'Generate new script'}</button>
      </div>
      {!canSave && <p className="muted small">Needs Upstash Redis connected to this project.</p>}
    </section>
  )
}

/* ------------------------------------------------------------------ history & backup */
function HistoryTab({ doc, act, busy, say }: { doc: Doc; act: Act; busy: boolean; say: (t: string, bad?: boolean) => void }) {
  const file = useRef<HTMLInputElement>(null)
  const download = () => {
    const blob = new Blob([JSON.stringify({ ...doc, history: [] }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `assistant-training-${doc.site}-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(a.href)
  }
  const upload = async (f: File) => {
    let data: unknown
    try { data = JSON.parse(await f.text()) } catch { say('That file is not a training backup.', true); return }
    const d = data as Partial<Doc>
    if (!confirm(`Replace ALL of this site's entries and tests with the backup (${d.entries?.length ?? 0} entries, ${d.tests?.length ?? 0} tests)?`)) return
    await act({ action: 'import', data }, 'Backup imported.')
  }
  return (
    <section>
      <div className="bar">
        <div className="intro"><p>Download a backup before big changes. A backup can only be imported into the same site.</p></div>
        <div className="grow" />
        <button className="ghost" onClick={download}>Download backup</button>
        <button className="ghost" disabled={busy} onClick={() => file.current?.click()}>Import backup...</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
      </div>
      <h2 className="h2">Recent changes</h2>
      {!doc.history.length && <div className="empty">No changes yet.</div>}
      <table className="pages">
        <tbody>{doc.history.map((h) => (
          <tr key={h.at + h.id + h.action}>
            <td className="muted small nowrap">{fmt(h.at)}</td><td><b>{h.action}</b></td><td>{h.label}</td>
            <td className="num">{h.before ? <button className="ghost sm" disabled={busy} onClick={() => act({ action: 'restore', at: h.at, id: h.id }, 'Restored the version from before this change.')}>Restore previous</button> : null}</td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  )
}

/* ------------------------------------------------------------------ look */
function Shell({ children }: { children: React.ReactNode }) {
  return <div className="admin"><style>{CSS}</style>{children}</div>
}

const CSS = `
.admin{--navy:#111B27;--navy2:#22374F;--orange:#F36B18;--orange2:#FFB15C;--ink:#111B27;--muted:#5D6B7C;--line:#E3E8EF;--bg:#F6F8FB;--green:#12805C;--red:#C63A2B;
  min-height:100vh;background:var(--bg);color:var(--ink);font:14px/1.5 Inter,system-ui,-apple-system,Segoe UI,sans-serif}
.admin *{box-sizing:border-box}
.admin a{color:var(--orange)}
.admin code{font:12px ui-monospace,Menlo,Consolas,monospace;background:#EEF1F5;padding:1px 5px;border-radius:4px;margin-right:4px}
.center{padding:80px;text-align:center}.muted{color:var(--muted)}.small{font-size:12px}.nowrap{white-space:nowrap}.grow{flex:1}
.top{padding:14px 0;background:linear-gradient(120deg,var(--navy) 0%,var(--navy2) 100%);color:#fff}
.brand{display:flex;align-items:center;gap:14px}.logo-chip{display:flex;align-items:center;background:#fff;border-radius:10px;padding:6px 10px}.logo-chip img{display:block;height:38px;width:auto}.brand-name{font-weight:700;font-size:17px}.brand-sub{font-size:12px;color:#C9D3E0}
.site-pill{margin-left:auto;display:flex;align-items:center;gap:8px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16);padding:6px 12px;border-radius:999px;font-size:13px}
.site-pill a{color:#fff;text-decoration:none}.dot{width:8px;height:8px;border-radius:50%;background:var(--orange)}
.banner{margin:14px 0 0;padding:10px 14px;border-radius:10px;background:#FFF4EC;border:1px solid #FAD3B8}.banner.bad{background:#FDECEA;border-color:#F3B9B2;color:#7A1E13}.banner ul{margin:6px 0 0;padding-left:18px}
.tabs{padding:16px 0 0;border-bottom:1px solid var(--line);background:#fff}
.tabs-in{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch}.tabs-in::-webkit-scrollbar{display:none}
.tab{border:0;background:none;padding:10px 14px;font:600 14px Inter,sans-serif;color:var(--muted);cursor:pointer;border-bottom:3px solid transparent;white-space:nowrap}
.tab.on{color:var(--ink);border-bottom-color:var(--orange)}
.body{max-width:1080px;margin:0 auto;padding:22px 28px 60px}
.profile-grid{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:18px;align-items:start}
.profile-form{margin:0}
.field{display:grid;gap:6px;font-size:13px}
.rte{border:1px solid var(--line);border-radius:10px;background:#fff;overflow:hidden}
.rte:focus-within{outline:2px solid rgba(243,107,24,.35);border-color:var(--orange)}
.rte-bar{display:flex;flex-wrap:wrap;gap:4px;padding:6px;border-bottom:1px solid var(--line);background:#F8FAFC}
.rte-btn{border:1px solid transparent;background:none;border-radius:7px;padding:5px 9px;font:500 13px Inter,sans-serif;color:var(--ink);cursor:pointer;min-width:32px}
.rte-btn:hover{background:#fff;border-color:var(--line)}
.rte-btn.b{font-weight:800}.rte-btn.i{font-style:italic;font-family:Georgia,serif}.rte-btn.u{text-decoration:underline}
.rte-area{min-height:120px;padding:10px 12px;font:14px/1.5 Inter,sans-serif;outline:none;overflow-wrap:anywhere}
.rte-area ul,.rte-area ol,.pv-bubble ul,.pv-bubble ol{margin:.35em 0;padding-left:1.3em}
.rte-area p,.pv-bubble p{margin:0 0 .5em}
.rte-area a,.pv-bubble a{color:var(--orange)}
.preview{position:sticky;top:12px}
.preview-label{margin-bottom:6px}
.pv-widget{border-radius:16px;overflow:hidden;box-shadow:0 10px 30px rgba(17,27,39,.15);background:#fff;border:1px solid var(--line)}
.pv-head{display:flex;align-items:center;gap:12px;background:var(--navy);padding:14px 16px;color:#fff}
.pv-logo{display:flex;background:#fff;border-radius:10px;padding:6px 9px;flex-shrink:0}.pv-logo img{height:28px;width:auto;display:block}
.pv-text{min-width:0}.pv-name{font-weight:700;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pv-sub{font-size:13px;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pv-body{padding:16px;background:#fff;min-height:140px}
.pv-msg{display:flex;gap:10px;align-items:flex-start}
.pv-avatar{width:36px;height:36px;flex-shrink:0}
.pv-bubble{background:#F3F5F8;border-radius:16px;border-top-left-radius:4px;padding:10px 14px;font-size:14px;line-height:1.5;overflow-wrap:anywhere}
.wrap{max-width:1080px;margin:0 auto;padding:0 28px}
.top-in{display:flex;align-items:center;gap:18px}
.brand{min-width:0}
.drop{display:flex;align-items:center;gap:12px;flex-wrap:wrap;border:1.5px dashed #D5DDE7;border-radius:12px;padding:12px 14px;background:#FAFBFD;transition:border-color .15s,background .15s}
.drop.on{border-color:var(--orange);background:#FFF6EF}
.drop .muted{flex:1;min-width:220px;line-height:1.45}
.upload-msg{font-size:13px;padding:8px 12px;border-radius:9px;background:#EEF7F1;color:#1D6B48}
.upload-msg.reading{background:#F1F3F7;color:var(--muted)}
.upload-msg.error{background:#FDECEA;color:var(--red)}
.label-row{display:flex;justify-content:space-between;gap:10px;align-items:baseline}
.count.warn{color:#B4500F}
.file-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#F1F3F7;border-radius:7px;padding:2px 8px;color:var(--muted);margin:0 0 6px}
.source-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.source-row .file-chip{margin:0}
.link{border:0;background:none;padding:0;color:var(--orange);font:inherit;cursor:pointer;text-decoration:underline}
.long summary{list-style:none;cursor:pointer}.long summary::-webkit-details-marker{display:none}
.long .more{display:inline-block;margin-top:6px;font-size:13px;font-weight:600;color:var(--orange)}
.long .hide,.long[open] .show,.long[open] summary .content{display:none}.long[open] .hide{display:inline}
.long[open] summary{order:2}.long[open]{display:flex;flex-direction:column}
.card h3,.content{overflow-wrap:anywhere}
.intro p{margin:0 0 14px;color:var(--muted);max-width:760px}
.bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.seg{display:inline-flex;background:#fff;border:1px solid var(--line);border-radius:10px;padding:3px}
.seg button{border:0;background:none;padding:6px 11px;border-radius:7px;font:500 13px Inter,sans-serif;color:var(--muted);cursor:pointer}
.seg button.on{background:var(--navy);color:#fff}
button{font-family:Inter,sans-serif}
.primary{border:0;background:var(--orange);color:#fff;font-weight:600;padding:9px 16px;border-radius:9px;cursor:pointer;box-shadow:0 2px 8px rgba(243,107,24,.25)}
.primary:hover{background:#DC5C0E}.primary:disabled{opacity:.45;cursor:default;box-shadow:none}.primary.sm{padding:6px 12px;font-size:13px}
.ghost{border:1px solid var(--line);background:#fff;color:var(--ink);font-weight:500;padding:8px 13px;border-radius:9px;cursor:pointer}
.ghost:hover{border-color:#C5CFDB}.ghost:disabled{opacity:.5;cursor:default}.ghost.sm{padding:5px 10px;font-size:12px}.ghost.danger{color:var(--red)}
.ghost.light{background:transparent;color:#fff;border-color:rgba(255,255,255,.3)}
.search,.admin input,.admin textarea,.admin select{font:14px Inter,sans-serif;border:1px solid var(--line);border-radius:9px;padding:8px 11px;background:#fff;color:var(--ink);width:100%}
.admin .search{width:240px}.admin textarea{resize:vertical;line-height:1.5}
.admin input:focus,.admin textarea:focus,.admin select:focus{outline:2px solid rgba(243,107,24,.35);border-color:var(--orange)}
.adds{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap}
.cards{display:grid;gap:12px}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px 18px;box-shadow:0 1px 2px rgba(17,27,39,.04)}
.card.is-draft{border-color:#F7C9A6;box-shadow:inset 4px 0 0 var(--orange)}.card.test.pass{box-shadow:inset 4px 0 0 var(--green)}.card.test.fail{box-shadow:inset 4px 0 0 var(--red)}
.card-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.card h3{margin:0 0 4px;font-size:15px}.content{margin:0;white-space:pre-wrap;color:#2A3746}
.type,.status{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;text-transform:uppercase;letter-spacing:.3px}
.t-faq{background:#E8F0FA;color:#2B5C93}.t-instruction{background:#111B27;color:#fff}.t-knowledge{background:#EEF7F1;color:#1D6B48}
.s-live{background:#E7F6EF;color:var(--green)}.s-draft{background:#FFF0E5;color:#B4500F}.s-fail{background:#FDECEA;color:var(--red)}.s-none{background:#EEF1F5;color:var(--muted)}
.tags{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}.tags span{font-size:12px;background:#F1F3F7;border-radius:6px;padding:1px 7px;color:var(--muted)}
.actions{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}
.was{margin-top:8px;font-size:13px;color:var(--muted)}.was summary{cursor:pointer}.was p{white-space:pre-wrap;margin:6px 0 0}
.expect{display:flex;gap:14px;flex-wrap:wrap;font-size:13px;color:var(--muted);margin-top:4px}
.failures{margin:8px 0 0;padding-left:18px;color:var(--red);font-size:13px}
.editor{background:#fff;border:1px solid #F7C9A6;border-radius:14px;padding:16px 18px;margin-bottom:12px;display:grid;gap:10px;box-shadow:0 6px 24px rgba(17,27,39,.08)}
.editor label{display:grid;gap:5px;font-weight:600;font-size:13px}.editor label .muted{font-weight:400}
.editor-head{display:flex;gap:10px;align-items:center}.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.empty{padding:28px;text-align:center;color:var(--muted);background:#fff;border:1px dashed var(--line);border-radius:14px}
.chat-wrap{display:flex;flex-direction:column;height:calc(100vh - 290px);min-height:420px}
.chat{flex:1;overflow-y:auto;background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px;display:flex;flex-direction:column;gap:10px}
.msg{display:flex;flex-direction:column;max-width:78%}.msg.user{align-self:flex-end;align-items:flex-end}
.bubble{padding:10px 14px;border-radius:16px;white-space:pre-wrap}.msg.user .bubble{background:var(--orange);color:#fff;border-bottom-right-radius:4px}
.msg.assistant .bubble{background:#F3F5F8;border-bottom-left-radius:4px}.msg.error .bubble{background:#FDECEA;color:var(--red)}
.note{font-size:12px;color:#B4500F;margin-top:4px}
.typing{display:flex;gap:4px}.typing i{width:7px;height:7px;border-radius:50%;background:#9AA6B5;animation:b 1s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}
@keyframes b{0%,80%,100%{opacity:.3}40%{opacity:1}}
.composer{display:flex;gap:8px;margin-top:10px}
.pages{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.pages th,.pages td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);font-size:13px;vertical-align:top}.pages th{background:#F8FAFC;color:var(--muted);font-weight:600}.num{text-align:right}
.raw{max-height:420px;overflow:auto;background:var(--navy);color:#E6ECF3;padding:16px;border-radius:12px;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap}
.h2{font-size:15px;margin:18px 0 10px}
.login{max-width:380px;margin:12vh auto;background:#fff;border:1px solid var(--line);border-radius:18px;padding:30px;display:grid;gap:12px;text-align:center;box-shadow:0 18px 50px rgba(17,27,39,.10)}
.login h1{margin:0;font-size:22px}.login p{margin:0}.login img{margin:0 auto}.err{color:var(--red);font-size:13px}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--navy);color:#fff;padding:10px 16px;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.25);z-index:9;max-width:90vw}
.toast.bad{background:var(--red)}
@media (max-width:900px){.profile-grid{grid-template-columns:1fr}.preview{position:static}}
@media (max-width:720px){
.wrap{padding:0 16px}.top{padding:12px 0}.top-in{flex-wrap:wrap;gap:10px 12px}
.brand{flex:1;gap:10px}.logo-chip{padding:5px 8px}.logo-chip img{height:28px}.brand-name{font-size:15px}
.site-pill{order:3;margin-left:0;width:100%;font-size:12px;overflow:hidden;white-space:nowrap}.site-pill a{overflow:hidden;text-overflow:ellipsis}
.body{padding:16px 16px 48px}.two{grid-template-columns:1fr}.admin .search{width:100%}.tabs{padding:6px 0 0}.tab{padding:10px 10px;font-size:13px}
.bar>.grow{display:none}.bar>.primary{width:100%}.seg{max-width:100%;overflow-x:auto}
.card,.editor{padding:14px}.card-head{flex-wrap:wrap}
.actions>button{flex:1 1 auto}
.pages{display:block;overflow-x:auto;white-space:nowrap}
.msg{max-width:92%}.chat-wrap{height:calc(100vh - 230px);min-height:360px}.chat{padding:12px}
.login{margin:8vh 16px;padding:24px}
.toast{left:16px;right:16px;transform:none;text-align:center}
}
@media (max-width:420px){.brand-sub{display:none}.drop>button{width:100%}}
`
