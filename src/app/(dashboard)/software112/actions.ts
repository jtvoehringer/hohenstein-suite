'use server'

// ── Server Actions: software:112-Mandanten & Zahlungs-Sync ────────────────────
// Rückmeldung 31.8.2026 ("Zahlungstracking in die Hohenstein Suite übernehmen
// und bei den Kunden im E&A-Modul anhängen, bei 200 Mandanten gehen wir sonst
// bei Abstimmungsarbeiten unter"): Admin-only wie der Demo-Bereich. Verknüpft
// software:112-Mandanten mit CRM-Firmen; die Stripe-Zahlungen bucht die Suite
// seit KAN-448 selbst (Webhook + täglicher Abgleich, src/lib/stripe).

import { revalidatePath } from 'next/cache'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentMembership, canAdmin } from '@/lib/auth/roles'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { heuteWien, plusTage } from '@/lib/datum/wien'
import { stripeApi, stripeKonfiguriert } from '@/lib/stripe/api'
import { ladeStripeKontext, ordneOffeneZu, stripeTenantId } from '@/lib/stripe/buchen'
import { stripeAbgleich, type AbgleichErgebnis } from '@/lib/stripe/ereignisse'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>
type Ergebnis<T = undefined> = { ok: true; data?: T } | { ok: false; fehler: string }

async function ctx() {
  const membership = await getCurrentMembership()
  if (!membership) throw new Error('Kein aktiver Mandant')
  if (!canAdmin(membership.role)) throw new Error('Dieser Bereich ist nur für das Management-Team (Admins).')
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  return { supabase, tenantId: membership.tenantId, userId: user?.id ?? null }
}

function fehler(e: unknown): { ok: false; fehler: string } {
  return { ok: false, fehler: e instanceof Error ? e.message : String(e) }
}

function neuSetzen() {
  revalidatePath('/software112')
}

/** Eine bestehende CRM-Firma mit einem software:112-Mandanten verknüpfen */
export async function verknuepfeFirmaAction(s112TenantId: string, firmaId: string): Promise<Ergebnis> {
  try {
    const { supabase, tenantId } = await ctx()
    const { data: firma } = await (supabase.from('firmen') as R)
      .select('id').eq('id', firmaId).eq('tenant_id', tenantId).maybeSingle()
    if (!firma) return { ok: false, fehler: 'Firma nicht gefunden.' }
    // .select() erzwingen: ohne Rückgabe meldet Supabase ein durch RLS
    // stillschweigend auf 0 Zeilen blockiertes Update NICHT als Fehler.
    const { data: aktualisiert, error } = await (supabase.from('firmen') as R)
      .update({ s112_tenant_id: s112TenantId }).eq('id', firmaId).eq('tenant_id', tenantId)
      .select('id')
    if (error) {
      if ((error as R).code === '23505') return { ok: false, fehler: 'Dieser Mandant ist bereits mit einer anderen Firma verknüpft.' }
      return { ok: false, fehler: (error as R).message }
    }
    if (!aktualisiert || (aktualisiert as R[]).length === 0) {
      return { ok: false, fehler: 'Verknüpfung wurde nicht gespeichert (keine Berechtigung oder Firma nicht mehr vorhanden).' }
    }
    neuSetzen()
    return { ok: true }
  } catch (e) { return fehler(e) }
}

/** Verknüpfung aufheben (z.B. um mit einer anderen Firma neu zu verknüpfen) */
export async function entknuepfeFirmaAction(firmaId: string): Promise<Ergebnis> {
  try {
    const { supabase, tenantId } = await ctx()
    const { data: aktualisiert, error } = await (supabase.from('firmen') as R)
      .update({ s112_tenant_id: null }).eq('id', firmaId).eq('tenant_id', tenantId)
      .select('id')
    if (error) return { ok: false, fehler: (error as R).message }
    if (!aktualisiert || (aktualisiert as R[]).length === 0) {
      return { ok: false, fehler: 'Änderung wurde nicht gespeichert (keine Berechtigung oder Firma nicht mehr vorhanden).' }
    }
    neuSetzen()
    return { ok: true }
  } catch (e) { return fehler(e) }
}

/** Neue CRM-Firma direkt aus einem software:112-Mandanten anlegen und verknüpfen */
export async function firmaAusMandantAnlegenAction(s112TenantId: string, name: string): Promise<Ergebnis<{ firmaId: string }>> {
  try {
    const { supabase, tenantId } = await ctx()
    const n = name.trim()
    if (!n) return { ok: false, fehler: 'Bitte einen Namen angeben.' }
    const { data, error } = await (supabase.from('firmen') as R)
      .insert({ tenant_id: tenantId, name: n, segment: 'weinbau', quelle: 'software112', ist_kunde: true, is_lead: false, s112_tenant_id: s112TenantId })
      .select('id').single()
    if (error) {
      if ((error as R).code === '23505') return { ok: false, fehler: 'Dieser Mandant ist bereits mit einer anderen Firma verknüpft.' }
      return { ok: false, fehler: (error as R).message }
    }
    neuSetzen()
    return { ok: true, data: { firmaId: (data as R).id as string } }
  } catch (e) { return fehler(e) }
}

// ── Stripe-Buchungen (KAN-448) ────────────────────────────────────────────────
// Zahlungen bucht die Suite selbst: Stripe meldet jedes Ereignis an /api/stripe/webhook, der tägliche
// Abgleich (/api/cron/stripe-abgleich) holt Verlorenes nach. Hier nur der Abgleich auf Knopfdruck und
// die Zuordnung eines Stripe-Kunden, den die Suite keiner Firma zuordnen konnte.

/** Abgleich der letzten 14 Tage sofort ausführen (wie der tägliche Lauf) */
export async function stripeAbgleichAction(): Promise<Ergebnis<AbgleichErgebnis>> {
  try {
    const { tenantId } = await ctx()
    if (tenantId !== stripeTenantId()) return { ok: false, fehler: 'Stripe bucht nur in den Mandanten der Hohenstein Partner OG.' }
    if (!stripeKonfiguriert()) return { ok: false, fehler: 'Stripe ist noch nicht eingerichtet (STRIPE_SECRET_KEY fehlt in Vercel).' }
    const data = await stripeAbgleich(createSupabaseAdminClient(), stripeApi(), tenantId, plusTage(heuteWien(), -14))
    neuSetzen()
    revalidatePath('/buchhaltung')
    return { ok: true, data }
  } catch (e) { return fehler(e) }
}

/** Stripe-Kunden einer Firma zuordnen – die bereits gebuchten Zahlungen dieses Kunden werden nachgezogen */
export async function ordneStripeKundeZuAction(stripeKundeId: string, firmaId: string): Promise<Ergebnis<{ nachgezogen: number }>> {
  try {
    const { supabase, tenantId } = await ctx()
    if (!/^cus_[A-Za-z0-9]+$/.test(stripeKundeId)) return { ok: false, fehler: 'Ungültige Stripe-Kunden-ID.' }
    const { data: firma, error: ladeFehler } = await (supabase.from('firmen') as R)
      .select('id, name, account_manager, stripe_customer_id').eq('id', firmaId).eq('tenant_id', tenantId).maybeSingle()
    if (ladeFehler) return { ok: false, fehler: (ladeFehler as R).message }
    if (!firma) return { ok: false, fehler: 'Firma nicht gefunden.' }
    // Hat die Firma schon einen anderen Stripe-Kunden, bleibt dieser stehen – der weitere Kunde wird über
    // seine zugeordneten Bewegungen wiedererkannt (findeFirma), sonst ginge die erste Verknüpfung verloren
    if (!(firma as R).stripe_customer_id) {
      const { data: aktualisiert, error } = await (supabase.from('firmen') as R)
        .update({ stripe_customer_id: stripeKundeId }).eq('id', firmaId).eq('tenant_id', tenantId).select('id')
      if (error) {
        if ((error as R).code === '23505') return { ok: false, fehler: 'Dieser Stripe-Kunde ist bereits einer anderen Firma zugeordnet.' }
        return { ok: false, fehler: (error as R).message }
      }
      if (!aktualisiert || (aktualisiert as R[]).length === 0) return { ok: false, fehler: 'Zuordnung wurde nicht gespeichert (keine Berechtigung oder Firma nicht mehr vorhanden).' }
    }
    let nachgezogen = 0
    if (stripeKonfiguriert() && tenantId === stripeTenantId()) {
      const admin = createSupabaseAdminClient()
      nachgezogen = await ordneOffeneZu(await ladeStripeKontext(admin, stripeApi(), tenantId), {
        kundeId: stripeKundeId,
        firma: { id: (firma as R).id, name: (firma as R).name, accountManager: (firma as R).account_manager ?? null },
      })
    }
    neuSetzen()
    revalidatePath('/buchhaltung')
    return { ok: true, data: { nachgezogen } }
  } catch (e) { return fehler(e) }
}
