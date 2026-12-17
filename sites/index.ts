import { checkoutchamp } from './checkoutchamp'
import { sales } from './sales'
import type { SiteProfile } from './types'

/** Every site this codebase can serve. To add a site: create sites/<id>.ts, add it here, deploy a new Vercel project with SITE_ID=<id>. */
export const SITES: Readonly<Record<string, SiteProfile>> = Object.freeze({ [checkoutchamp.id]: checkoutchamp, [sales.id]: sales })

export type { SiteProfile, SeedEntry, SeedTest, EntryType } from './types'
