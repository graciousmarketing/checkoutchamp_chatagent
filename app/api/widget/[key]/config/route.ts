import { widgetConfig } from '@/lib/profile'
import { corsHeaders, gate, preflight } from '@/lib/guard'

type Ctx = { params: Promise<{ key: string }> }
export async function OPTIONS(req: Request, { params }: Ctx) { return preflight(req, (await params).key) }
export async function GET(req: Request, { params }: Ctx) {
  const g = await gate(req, (await params).key)
  if (!g.ok) return g.res
  return Response.json(await widgetConfig(new URL(req.url).origin), { headers: { ...corsHeaders(g.origin), 'Cache-Control': 'no-store, max-age=0' } })
}
