import { containsContactHandoff } from './contact-handoff'
import { kvGet, kvSet } from './kv'
import { agentKnowledge } from './knowledge'
import { runTurn } from './pipeline'
import { siteKey } from './site'
import type { TestCase } from './training'

export interface TestResult { id: string; pass: boolean; failures: string[]; reply: string; handoff: boolean; mode: 'live' | 'draft'; at: string; ms: number }

/** Checks a reply against a test's expectations. "a | b" in one include item = either phrase is enough. */
export function checkReply(t: Pick<TestCase, 'include' | 'exclude' | 'handoff'>, reply: string): { pass: boolean; failures: string[]; handoff: boolean } {
  const low = reply.toLowerCase()
  const failures: string[] = []
  for (const item of t.include) {
    const options = item.split('|').map((x) => x.trim().toLowerCase()).filter(Boolean)
    if (options.length && !options.some((o) => low.includes(o))) failures.push(`missing "${item}"`)
  }
  for (const item of t.exclude) if (item.trim() && low.includes(item.trim().toLowerCase())) failures.push(`contains "${item}"`)
  const handoff = containsContactHandoff(reply)
  if (t.handoff === 'yes' && !handoff) failures.push('expected the contact form')
  if (t.handoff === 'no' && handoff) failures.push('showed the contact form')
  return { pass: !failures.length, failures, handoff }
}

/** Runs one test against the real model, with the published knowledge (live) or with drafts included (draft). */
export async function runTest(t: TestCase, mode: 'live' | 'draft'): Promise<TestResult> {
  const started = Date.now()
  const k = await agentKnowledge(mode)
  const r = await runTurn({ text: t.question, mode: 'text', speak: false }, k)
  const c = checkReply(t, r.reply)
  const result: TestResult = { id: t.id, ...c, reply: r.reply, mode, at: new Date().toISOString(), ms: Date.now() - started }
  await saveResult(result)
  return result
}

// Last result per test, kept apart from the training data so running tests never conflicts with someone editing.
let memoryResults: Record<string, TestResult> = {}
export async function loadResults(): Promise<Record<string, TestResult>> {
  const raw = await kvGet(siteKey('test-results'))
  if (raw) { try { return JSON.parse(raw) as Record<string, TestResult> } catch { /* fall through */ } }
  return memoryResults
}
async function saveResult(r: TestResult) {
  const all = { ...(await loadResults()), [r.id]: r }
  memoryResults = all
  await kvSet(siteKey('test-results'), JSON.stringify(all), 90 * 86400)
}
export function _resetResults() { memoryResults = {} }
