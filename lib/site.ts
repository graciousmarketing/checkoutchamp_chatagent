import { SITES, type SiteProfile } from '@/sites'

/**
 * The one website this deployment serves. SITE_ID must name a profile in sites/; there is deliberately no default, so a
 * deployment that forgot it stops instead of quietly answering as another site.
 */
export class SiteConfigError extends Error {}

export function siteId(): string {
  return (process.env.SITE_ID ?? '').trim().toLowerCase()
}

export function currentSite(): SiteProfile {
  const id = siteId()
  if (!id) throw new SiteConfigError('SITE_ID is not set. Set it to one of: ' + Object.keys(SITES).join(', '))
  const site = Object.prototype.hasOwnProperty.call(SITES, id) ? SITES[id] : undefined
  if (!site) throw new SiteConfigError(`Unknown SITE_ID "${id}". Use one of: ${Object.keys(SITES).join(', ')}`)
  return site
}

/** The storage key for this site's data. Every stored value goes through this, so sites can never read each other's data, even on a shared database. */
export function siteKey(name: string): string {
  return `site:${currentSite().id}:${name}`
}

/** The only host the crawler may read for this site. */
export function siteHost(): string {
  return new URL(currentSite().siteUrl).host.toLowerCase()
}
