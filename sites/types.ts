/**
 * One website = one profile. A deployment serves exactly one profile, chosen by SITE_ID; nothing else in the app knows
 * about the other sites. Shared look and feel lives in lib/brand.ts, so a profile only holds what is specific to its site.
 */
export type EntryType = 'faq' | 'instruction' | 'knowledge'

/** A starting FAQ / instruction / knowledge article. Loaded (as published) the first time a deployment's training data is empty. */
export interface SeedEntry { type: EntryType; title: string; content: string; tags?: string[] }

/** A starting test case for the site's test suite. */
export interface SeedTest {
  question: string
  /** Every item must appear in the reply (case-insensitive). "a | b" inside one item = either is fine. */
  include?: string[]
  /** None of these may appear in the reply. */
  exclude?: string[]
  /** yes = the reply must show the contact form; no = it must not; any = not checked. */
  handoff?: 'yes' | 'no' | 'any'
  notes?: string
}

export interface SiteProfile {
  /** Matches SITE_ID. Also the prefix of every key this site stores, so two sites can never read each other's data. */
  id: string
  /** Who the visitor is talking to, e.g. "Gracious Marketing". */
  businessName: string
  /** The website's address. Its host is the only one the crawler will read. */
  siteUrl: string
  /** Sites allowed to embed this widget (exact hosts; "*.example.com" for subdomains). The crawler only uses the siteUrl host. */
  embedDomains: string[]
  /** One paragraph for the assistant: what this website offers and to whom. */
  about: string
  /** What the assistant helps with, one line each. */
  helpsWith: string[]
  /** sales = turn interested visitors into leads (contact form); support = hand off to a person only when needed. */
  leadMode: 'sales' | 'support'
  /** Pages to start crawling from when the site has no sitemap. The homepage is always included. */
  crawlStart?: string[]
  /** Paths never crawled (prefix match), e.g. "/wp-admin". */
  crawlExclude?: string[]
  /** Widget copy. */
  widget: { title: string; subtitle: string; greeting: string; startLead: string; popupText: string; contactTeam: string }
  seed: { entries: SeedEntry[]; tests: SeedTest[] }
}
