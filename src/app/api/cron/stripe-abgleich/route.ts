// GET /api/cron/stripe-abgleich – täglich (vercel.json, 05:15 UTC): Stripe-Bewegungen der letzten
// 14 Tage mit der E&A abgleichen und nachbuchen, was ein verlorener Webhook ausgelassen hat (KAN-448).
// Einmaliger Import der bisherigen Bewegungen: ?seit=JJJJ-MM-TT.
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { heuteWien, plusTage } from '@/lib/datum/wien'
import { stripeApi, stripeKonfiguriert } from '@/lib/stripe/api'
import { stripeTenantId } from '@/lib/stripe/buchen'
import { stripeAbgleich } from '@/lib/stripe/ereignisse'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization') ?? ''
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 })
  }
  if (!stripeKonfiguriert()) return NextResponse.json({ ok: true, hinweis: 'Stripe nicht konfiguriert (STRIPE_SECRET_KEY)' })

  const seitRoh = req.nextUrl.searchParams.get('seit') ?? ''
  const seit = /^\d{4}-\d{2}-\d{2}$/.test(seitRoh) ? seitRoh : plusTage(heuteWien(), -14)
  try {
    const ergebnis = await stripeAbgleich(createSupabaseAdminClient(), stripeApi(), stripeTenantId(), seit)
    return NextResponse.json({ ok: ergebnis.fehler.length === 0, ...ergebnis }, { status: ergebnis.fehler.length === 0 ? 200 : 500 })
  } catch (e) {
    return NextResponse.json({ ok: false, fehler: [e instanceof Error ? e.message : String(e)] }, { status: 500 })
  }
}
