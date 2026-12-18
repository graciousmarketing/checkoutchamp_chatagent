import { currentSite, SiteConfigError } from '@/lib/site'
import { currentWidgetKey } from '@/lib/widget-key'

export const dynamic = 'force-dynamic'

/** Test page: open it after deploying to try the assistant on the deployment itself. */
export default async function Page() {
  let site: ReturnType<typeof currentSite> | null = null, error = ''
  try { site = currentSite() } catch (e) { if (e instanceof SiteConfigError) error = e.message; else throw e }
  const key = site ? await currentWidgetKey() : ''
  return (
    <main style={{ maxWidth: 680, margin: '70px auto', padding: '0 22px', lineHeight: 1.6, fontFamily: 'Inter, system-ui, sans-serif', color: '#111B27' }}>
      <img src="/brand/gm-logo.png" alt="Gracious Marketing" width={240} height={61} />
      <h1 style={{ fontWeight: 700, margin: '18px 0 6px' }}>{site ? `${site.businessName} assistant is running` : 'Assistant not configured'}</h1>
      {site ? (
        <>
          <p>Site: <b>{site.id}</b> (<a href={site.siteUrl} style={{ color: '#F36B18' }}>{site.siteUrl}</a>). The assistant should appear in the bottom corner of this page.</p>
          <p>Train and test it at <a href="/admin" style={{ color: '#F36B18' }}>/admin</a> (needs this deployment&apos;s ADMIN_TOKEN).</p>
        </>
      ) : <p style={{ color: '#C63A2B' }}>{error} Add it in Vercel → Settings → Environment Variables and redeploy.</p>}
      {site && (key ? <script src="/voice-widget.js" data-key={key} async /> : <p style={{ color: '#C63A2B' }}>WIDGET_KEY is not set. Add it in Vercel → Settings → Environment Variables and redeploy.</p>)}
    </main>
  )
}
