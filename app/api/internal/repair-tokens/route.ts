import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { companies } from '@/lib/db/schema'
import { eq, sql, inArray } from 'drizzle-orm'
import { getSession } from '@/lib/auth/session'
import { cronSecretValid } from '@/lib/auth/cron-secret'

// Destructive: fix ATS types and mark dead companies inactive.
// Requires CRON_SECRET AND authenticated session.
export async function POST(req: NextRequest) {
  if (!cronSecretValid(req.headers.get('x-cron-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const session = await getSession()
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const fixes: Array<{ name: string; set: Partial<typeof companies.$inferInsert> }> = [
    { name: 'Cloudinary',      set: { ats_type: 'lever' } },
    { name: 'LogRocket',       set: { ats_type: 'lever' } },
    { name: 'Cohere',          set: { ats_type: 'ashby' } },
    { name: 'Zapier',          set: { ats_type: 'ashby' } },
    { name: 'Buffer',          set: { ats_type: 'ashby' } },
    { name: 'Coinbase',        set: { ats_type: 'greenhouse' } },
    { name: 'Robinhood',       set: { ats_type: 'greenhouse' } },
    { name: 'Square / Block',  set: { ats_type: 'greenhouse' } },
    { name: 'Loom',            set: { ats_type: 'ashby' } },
    { name: 'Preply',          set: { ats_type: 'ashby' } },
    { name: 'Trendyol',        set: { ats_type: 'lever' } },
    { name: 'Dream Games',     set: { ats_type: 'lever' } },
    { name: 'Spotify',         set: { ats_type: 'lever' } },
  ]

  const deadNames = [
    'Automattic','Zendesk','Notion','Miro','Sentry','Confluent','dbt Labs','Airbyte',
    'Render','1Password','Deel','Rippling','HashiCorp','DigitalOcean','Stytch','Monday.com',
    'FullStory','Hotjar','Heap','Help Scout','Front','Shopify','Coda','Weaviate','Pinecone',
    'Hugging Face','Weights & Biases','Qdrant','Mistral AI','Oyster','Multiplier','Workable',
    'Personio','Klarna','Revolut','Starling Bank','Plaid','Alan','Treatwell','Factorial',
    'Lottie Files','Hygraph','Prismic','Retool','Brainly','Turnitin',
    'Getir','Peak Games','Midas','Yemeksepeti','Colendi','iyzico','Craftgate','Commencis',
    'Armut','Jotform','Delivery Hero Turkey','Logiwa','Prisync','Good Job Games','Zynga Turkey',
    'Meta','Booking.com','Expedia','Trivago','Delivery Hero','Zalando','TeamViewer',
    'Criteo','Leboncoin','Uber','SoundCloud','Canva','Atlassian',
    'Doist','Whimsical','Maze','Pitch','Remote First Capital','Printful',
    'Liveblocks','PlanetScale','Neon','Turso','Fly.io','PropelAuth','Loops','Turntable',
  ]

  let typeFixed = 0
  for (const { name, set } of fixes) {
    const res = await db.update(companies).set(set).where(eq(companies.name, name))
    typeFixed += (res as unknown as { rowCount: number }).rowCount ?? 0
  }

  const deadRes = await db.update(companies)
    .set({ is_active: false })
    .where(inArray(companies.name, deadNames))

  const deactivated = (deadRes as unknown as { rowCount: number }).rowCount ?? 0

  const [{ count: totalActive }] = await db
    .select({ count: sql<number>`count(*)` })
    .from(companies)
    .where(eq(companies.is_active, true))

  const [{ count: totalInactive }] = await db
    .select({ count: sql<number>`count(*)` })
    .from(companies)
    .where(eq(companies.is_active, false))

  return NextResponse.json({
    ok: true,
    type_fixes_applied: typeFixed,
    deactivated,
    active_companies: Number(totalActive),
    inactive_companies: Number(totalInactive),
  })
}
