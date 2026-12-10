// ── Stripe-Stand für Morgenbericht, CRM-Karte und die Seite software:112 (server-only) ──
// Liest über den Benutzer-Client (RLS: Team-Mitglieder des Mandanten lesen stripe_bewegungen/-ereignisse).
import { stripeApi, stripeKonfiguriert } from './api'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SB = any

export type StripeBericht = {
  zahlungen24h: number
  fehlgeschlagen24h: number
  nichtZugeordnet: number
  offen: number
  fehlerEreignisse: number
  letztesEreignis: string | null
}

/** Kennzahlen: Zahlungen und Fehlversuche der letzten 24 Stunden, offene Zuordnungen und Handbuchungen insgesamt */
export async function stripeBericht(supabase: SB, tenantId: string): Promise<StripeBericht> {
  const seit = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const zaehle = (tabelle: string, bau: (q: SB) => SB) =>
    bau((supabase.from(tabelle) as SB).select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId))
  const [zahlungen, fehlgeschlagen, nichtZugeordnet, offen, fehler, letztes] = await Promise.all([
    zaehle('stripe_bewegungen', q => q.eq('art', 'zahlung').gte('erstellt_am', seit)),
    zaehle('stripe_ereignisse', q => q.eq('typ', 'invoice.payment_failed').eq('status', 'verarbeitet').gte('empfangen_am', seit)),
    zaehle('stripe_bewegungen', q => q.eq('status', 'nicht_zugeordnet')),
    zaehle('stripe_bewegungen', q => q.eq('status', 'offen')),
    zaehle('stripe_ereignisse', q => q.eq('status', 'fehler')),
    (supabase.from('stripe_ereignisse') as SB).select('empfangen_am').eq('tenant_id', tenantId).order('empfangen_am', { ascending: false }).limit(1).maybeSingle(),
  ])
  for (const r of [zahlungen, fehlgeschlagen, nichtZugeordnet, offen, fehler, letztes]) {
    if (r.error) throw new Error('Stripe-Stand nicht ladbar: ' + r.error.message)
  }
  return {
    zahlungen24h: zahlungen.count ?? 0, fehlgeschlagen24h: fehlgeschlagen.count ?? 0, nichtZugeordnet: nichtZugeordnet.count ?? 0,
    offen: offen.count ?? 0, fehlerEreignisse: fehler.count ?? 0, letztesEreignis: (letztes.data as R | null)?.empfangen_am ?? null,
  }
}

/** Zeile für den Morgenbericht: „x Zahlungen, y fehlgeschlagen, z nicht zugeordnet“ */
export function stripeBerichtText(b: StripeBericht): string {
  const teile = [`${b.zahlungen24h} ${b.zahlungen24h === 1 ? 'Zahlung' : 'Zahlungen'}`, `${b.fehlgeschlagen24h} fehlgeschlagen`, `${b.nichtZugeordnet} nicht zugeordnet`]
  if (b.offen > 0) teile.push(`${b.offen} von Hand zu buchen`)
  return teile.join(', ')
}

export type StripeRechnung = {
  id: string; nummer: string | null; datum: string; betrag: number; offen: number
  /** Erstatteter Betrag der Zahlung (0 = nichts erstattet) */
  erstattet: number
  status: 'bezahlt' | 'erstattet' | 'teilerstattet' | 'offen' | 'ueberfaellig' | 'entwurf' | 'storniert' | 'uneinbringlich'
  url: string | null
}
export type KundenAbrechnung = { rechnungen: StripeRechnung[]; offenerBetrag: number; paket: string | null; aboStatus: string | null }

const PAKET_LABEL: Record<string, string> = { basis: 'Basis', standard: 'Standard', premium: 'Premium' }

const cache = new Map<string, { bis: number; wert: KundenAbrechnung }>()

/** Paket, letzte Rechnungen und offene Beträge eines Stripe-Kunden – live aus Stripe, 60 s zwischengespeichert */
export async function kundenAbrechnung(kundeId: string): Promise<KundenAbrechnung | null> {
  if (!stripeKonfiguriert()) return null
  const treffer = cache.get(kundeId)
  if (treffer && treffer.bis > Date.now()) return treffer.wert
  const api = stripeApi()
  const [rechnungen, abos] = await Promise.all([
    api.get('/invoices', { customer: kundeId, limit: 12, expand: ['data.charge'] }),
    api.get('/subscriptions', { customer: kundeId, status: 'all', limit: 5 }),
  ])
  const jetzt = Date.now() / 1000
  const liste: StripeRechnung[] = ((rechnungen.data ?? []) as R[]).map(r => {
    const gesamt = Number(r.total ?? 0)
    const erstattetCent = typeof r.charge === 'object' && r.charge ? Number(r.charge.amount_refunded ?? 0) : 0
    const status: StripeRechnung['status'] = r.status === 'paid'
      ? (erstattetCent > 0 ? (erstattetCent >= gesamt ? 'erstattet' : 'teilerstattet') : 'bezahlt') : r.status === 'draft' ? 'entwurf' : r.status === 'void' ? 'storniert'
      : r.status === 'uncollectible' ? 'uneinbringlich' : r.due_date && Number(r.due_date) < jetzt || Number(r.attempt_count ?? 0) > 0 ? 'ueberfaellig' : 'offen'
    return {
      id: r.id, nummer: r.number ?? null, datum: new Date(Number(r.created) * 1000).toISOString(),
      betrag: gesamt / 100, erstattet: erstattetCent / 100, offen: r.status === 'open' ? Number(r.amount_remaining ?? 0) / 100 : 0, status,
      url: r.hosted_invoice_url ?? null,
    }
  })
  const abo = ((abos.data ?? []) as R[]).find(a => ['active', 'trialing', 'past_due', 'unpaid'].includes(a.status)) ?? ((abos.data ?? []) as R[])[0] ?? null
  const preisNamen = ((abo?.items?.data ?? []) as R[]).map(i => String(i.price?.nickname ?? i.price?.lookup_key ?? '')).filter(Boolean)
  const paketSchluessel = Object.keys(PAKET_LABEL).find(k => preisNamen.some(n => n.toLowerCase().includes(k))) ?? null
  const wert: KundenAbrechnung = {
    rechnungen: liste, offenerBetrag: Math.round(liste.reduce((s, r) => s + r.offen, 0) * 100) / 100,
    paket: paketSchluessel ? PAKET_LABEL[paketSchluessel] : null, aboStatus: (abo?.status as string | undefined) ?? null,
  }
  cache.set(kundeId, { bis: Date.now() + 60_000, wert })
  return wert
}
