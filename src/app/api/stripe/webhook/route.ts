// POST /api/stripe/webhook – Stripe-Ereignisse für die Buchhaltung (KAN-448)
// Eigener Endpunkt mit eigener Signatur, getrennt vom Webhook in software:112 (der das Abo steuert).
// Ohne Benutzersitzung: echt ist ein Aufruf nur mit gültiger stripe-signature (STRIPE_WEBHOOK_SECRET).
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { pruefeSignatur, stripeApi, stripeKonfiguriert } from '@/lib/stripe/api'
import { stripeTenantId } from '@/lib/stripe/buchen'
import { empfangeEreignis } from '@/lib/stripe/ereignisse'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const rohtext = await req.text()
  const secret = (process.env.STRIPE_WEBHOOK_SECRET ?? '').trim()
  // Ohne Secret oder Schlüssel nie verarbeiten (Konfigurationsfehler → 500, Stripe stellt erneut zu)
  if (!secret || !stripeKonfiguriert()) {
    console.error('[Stripe-Webhook] STRIPE_WEBHOOK_SECRET bzw. STRIPE_SECRET_KEY fehlt – Ereignis abgelehnt')
    return NextResponse.json({ fehler: 'Webhook nicht konfiguriert' }, { status: 500 })
  }
  if (!pruefeSignatur(rohtext, req.headers.get('stripe-signature') ?? '', secret)) {
    return NextResponse.json({ fehler: 'Ungültige Signatur' }, { status: 400 })
  }
  let ereignis: Record<string, unknown>
  try { ereignis = JSON.parse(rohtext) } catch { return NextResponse.json({ fehler: 'Ungültiger Inhalt' }, { status: 400 }) }

  const antwort = await empfangeEreignis(createSupabaseAdminClient(), stripeApi(), stripeTenantId(), ereignis)
  return NextResponse.json(antwort.body, { status: antwort.http })
}
