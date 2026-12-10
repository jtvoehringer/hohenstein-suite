// ── Stripe-Ereignisse verarbeiten und täglicher Abgleich (server-only) ───────
// KAN-448. Der Webhook nimmt ein Ereignis nur als Anstoß: das betroffene Objekt
// wird frisch von Stripe geladen (feste API-Version, Reihenfolge der Zustellung
// egal) und die zugehörigen Bewegungen werden gebucht. Der tägliche Abgleich
// geht alle Bewegungen des Zeitraums durch und holt nach, was fehlt.
import type { SupabaseClient } from '@supabase/supabase-js'
import { heuteWien, tagText } from '@/lib/datum/wien'
import { idVon, type StripeApi } from './api'
import { aufgabeAnlegen } from './aufgabe'
import { findeFirma, ladeStripeKontext, ordneOffeneZu, verarbeiteBewegung, type BewegungsErgebnis, type StripeKontext } from './buchen'
import { euro, tagWien } from './plan'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

const betragText = (cent: number) => euro(cent).toLocaleString('de-AT', { style: 'currency', currency: 'EUR' })

/** Ereignisse, die der Webhook-Endpunkt in Stripe abonnieren soll */
export const STRIPE_EREIGNISSE = [
  'invoice.paid', 'invoice.payment_failed',
  'charge.refunded', 'refund.created', 'refund.updated', 'refund.failed',
  'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated', 'charge.dispute.closed',
  'payout.paid', 'payout.failed', 'payout.canceled',
] as const

export type EreignisErgebnis = { status: 'verarbeitet' | 'ignoriert'; bewegungen: BewegungsErgebnis[]; hinweis?: string }

/** Ein (bereits auf Signatur geprüftes) Ereignis verarbeiten – wirft bei Fehlern, damit Stripe erneut zustellt */
export async function verarbeiteEreignis(k: StripeKontext, ereignis: R): Promise<EreignisErgebnis> {
  const typ = String(ereignis.type ?? '')
  const objektId = idVon(ereignis.data?.object)
  if (!objektId) return { status: 'ignoriert', bewegungen: [], hinweis: 'Ereignis ohne Objekt' }
  const buche = async (ids: (string | null | undefined)[]): Promise<EreignisErgebnis> => {
    const bewegungen: BewegungsErgebnis[] = []
    for (const id of ids) if (id) bewegungen.push(await verarbeiteBewegung(k, id))
    return { status: 'verarbeitet', bewegungen }
  }

  switch (typ) {
    case 'invoice.paid':
    case 'invoice.payment_succeeded': {
      const rechnung = await k.api.get(`/invoices/${objektId}`)
      const zahlungId = idVon(rechnung.charge)
      if (!zahlungId) return rechnungOhneStripeZahlung(k, rechnung)
      const zahlung = await k.api.get(`/charges/${zahlungId}`)
      const btId = idVon(zahlung.balance_transaction)
      // Bewegung noch nicht da (Zahlung in Bearbeitung): Fehler → Stripe stellt erneut zu, der Abgleich holt es sonst nach
      if (!btId) throw new Error(`Zahlung ${zahlungId} hat noch keine Bewegung (Status ${zahlung.status}).`)
      return buche([btId])
    }
    case 'invoice.payment_failed':
      return zahlungFehlgeschlagen(k, await k.api.get(`/invoices/${objektId}`), ereignis)
    case 'charge.refunded': {
      const erstattungen = await k.api.liste('/refunds', { charge: objektId })
      return buche(erstattungen.flatMap(r => [idVon(r.balance_transaction), idVon(r.failure_balance_transaction)]))
    }
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
    case 'charge.refund.updated': {
      const r = await k.api.get(`/refunds/${objektId}`)
      return buche([idVon(r.balance_transaction), idVon(r.failure_balance_transaction)])
    }
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
    case 'charge.dispute.closed': {
      const d = await k.api.get(`/disputes/${objektId}`)
      return buche(((d.balance_transactions ?? []) as unknown[]).map(idVon))
    }
    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled': {
      const p = await k.api.get(`/payouts/${objektId}`)
      return buche([idVon(p.balance_transaction), idVon(p.failure_balance_transaction)])
    }
    default:
      return { status: 'ignoriert', bewegungen: [], hinweis: `Ereignisart ${typ} wird nicht gebucht` }
  }
}

/**
 * Bezahlte Rechnung ohne Stripe-Zahlung: 0-€-Rechnung (nichts zu buchen) oder außerhalb von Stripe
 * bezahlt („auf Rechnung“, Überweisung) – das Geld kommt am Bankkonto an und wird dort von Hand
 * gebucht; die Suite legt dafür einmal eine Aufgabe an.
 */
async function rechnungOhneStripeZahlung(k: StripeKontext, rechnung: R): Promise<EreignisErgebnis> {
  const gesamt = Number(rechnung.total ?? 0)
  if (gesamt === 0 || !rechnung.paid_out_of_band) {
    return { status: 'ignoriert', bewegungen: [], hinweis: gesamt === 0 ? 'Rechnung über 0 € – nichts zu buchen' : 'Rechnung ohne Stripe-Zahlung (Guthaben verrechnet)' }
  }
  const kundeId = idVon(rechnung.customer)
  const kunde = kundeId ? await k.api.get(`/customers/${kundeId}`).catch(() => null) : null
  const firma = await findeFirma(k, kundeId, kunde && !kunde.deleted ? kunde : null)
  const name = firma?.name ?? String(rechnung.customer_name ?? 'unbekannter Kunde')
  const bezahltAm = Number(rechnung.status_transitions?.paid_at ?? rechnung.created)
  const hinweis = `Stripe-Rechnung ${rechnung.number ?? rechnung.id} wurde außerhalb von Stripe als bezahlt markiert – Einnahme bitte am Bankkonto von Hand buchen.`
  const { data, error } = await (k.admin.from('stripe_bewegungen') as Admin).insert({
    tenant_id: k.tenantId, bt_id: `ohne_stripe:${rechnung.id}`, typ: 'paid_out_of_band', art: 'ohne_stripe', status: 'offen',
    betrag: euro(gesamt), gebuehr: 0, datum: tagWien(bezahltAm), quelle_id: rechnung.id, stripe_customer_id: kundeId, kunde_name: name,
    firma_id: firma?.id ?? null, invoice_id: rechnung.id, rechnungsnummer: rechnung.number ?? null, hinweis,
  }).select('id').single()
  if (error) {
    if (error.code === '23505') return { status: 'verarbeitet', bewegungen: [] }
    throw new Error('Rechnung ohne Stripe-Zahlung nicht protokolliert: ' + error.message)
  }
  const aufgabeId = await aufgabeAnlegen(k.admin, {
    tenantId: k.tenantId, bereich: 'ea', prioritaet: 'normal', firmaId: firma?.id ?? null,
    titel: `Stripe-Rechnung von Hand buchen: ${name} (${betragText(gesamt)})`,
    beschreibung: `${hinweis}\n\nRechnung: ${rechnung.hosted_invoice_url ?? rechnung.id}`,
  })
  await (k.admin.from('stripe_bewegungen') as Admin).update({ aufgabe_id: aufgabeId }).eq('id', (data as R).id)
  return { status: 'verarbeitet', bewegungen: [{ btId: `ohne_stripe:${rechnung.id}`, art: 'ohne_stripe', status: 'offen', neu: 0, hinweis }] }
}

/** Fehlgeschlagene Zahlung: keine Buchung – Aktivität am Kunden, beim ersten Fehlversuch je Rechnung eine Aufgabe für den Account Manager */
async function zahlungFehlgeschlagen(k: StripeKontext, rechnung: R, ereignis: R): Promise<EreignisErgebnis> {
  const kundeId = idVon(rechnung.customer)
  const kunde = kundeId ? await k.api.get(`/customers/${kundeId}`).catch(() => null) : null
  const firma = await findeFirma(k, kundeId, kunde && !kunde.deleted ? kunde : null)
  const name = firma?.name ?? String(rechnung.customer_name ?? kunde?.name ?? 'unbekannter Kunde')
  const nummer = String(rechnung.number ?? rechnung.id)
  const betrag = betragText(Number(rechnung.amount_due ?? rechnung.total ?? 0))
  const versuch = Number(rechnung.attempt_count ?? 1)
  const naechster = rechnung.next_payment_attempt ? tagText(tagWien(Number(rechnung.next_payment_attempt))) : null
  const text = `Die Zahlung der Stripe-Rechnung ${nummer} über ${betrag} ist fehlgeschlagen (Versuch ${versuch}).`
    + (naechster ? ` Stripe versucht es am ${naechster} erneut.` : ' Stripe unternimmt keinen weiteren Versuch.')
    + (rechnung.hosted_invoice_url ? `\nRechnung: ${rechnung.hosted_invoice_url}` : '')

  if (firma) {
    const { error } = await (k.admin.from('aktivitaeten') as Admin).insert({
      tenant_id: k.tenantId, firma_id: firma.id, art: 'notiz', betreff: `Stripe: Zahlung fehlgeschlagen (${nummer})`,
      beschreibung: text, datum: heuteWien(), ganztags: true, erledigt: true,
    })
    if (error) throw new Error('Aktivität nicht angelegt: ' + error.message)
  }
  // Aufgabe nur beim ersten Fehlversuch dieser Rechnung (Stripe meldet jeden Versuch)
  const { count, error: zFehler } = await (k.admin.from('stripe_ereignisse') as Admin)
    .select('id', { count: 'exact', head: true }).eq('tenant_id', k.tenantId).eq('typ', 'invoice.payment_failed')
    .eq('objekt_id', rechnung.id).eq('status', 'verarbeitet').neq('event_id', String(ereignis.id ?? ''))
  if (zFehler) throw new Error('Frühere Fehlversuche nicht ladbar: ' + zFehler.message)
  if (!count) {
    await aufgabeAnlegen(k.admin, {
      tenantId: k.tenantId, bereich: 'crm', prioritaet: 'hoch', firmaId: firma?.id ?? null, verantwortlichId: firma?.accountManager ?? null,
      titel: `Stripe-Zahlung fehlgeschlagen: ${name} (${betrag})`,
      beschreibung: `${text}\n\nBitte beim Kunden nachfragen (Karte abgelaufen, Konto nicht gedeckt?) – software:112 sperrt den Betrieb, wenn Stripe aufgibt.`,
    })
  }
  return { status: 'verarbeitet', bewegungen: [] }
}

// ── Webhook: Ereignis genau einmal ───────────────────────────────────────────

export type WebhookAntwort = { http: number; body: R }

/**
 * Ereignis protokollieren und verarbeiten. Die Ereignis-ID ist eindeutig: ein zweites Mal zugestellt,
 * wird ein bereits verarbeitetes Ereignis nur bestätigt. Fehler → 500, Stripe stellt erneut zu.
 */
export async function empfangeEreignis(admin: SupabaseClient, api: StripeApi, tenantId: string, ereignis: R): Promise<WebhookAntwort> {
  const eventId = String(ereignis.id ?? '')
  const typ = String(ereignis.type ?? '')
  if (!eventId || !typ) return { http: 400, body: { fehler: 'Ereignis ohne ID oder Art' } }
  const tabelle = () => admin.from('stripe_ereignisse') as Admin

  // Testereignisse nie in den Mandanten des Live-Schlüssels buchen (und umgekehrt)
  if (!!ereignis.livemode !== api.live) {
    const { error } = await tabelle().insert({
      tenant_id: tenantId, event_id: eventId, typ, objekt_id: idVon(ereignis.data?.object), livemode: !!ereignis.livemode,
      status: 'ignoriert', fehler: 'Modus des Ereignisses passt nicht zum Stripe-Schlüssel', verarbeitet_am: new Date().toISOString(),
    })
    if (error && error.code !== '23505') return { http: 500, body: { fehler: 'Ereignis nicht protokolliert' } }
    return { http: 200, body: { erhalten: true, ignoriert: 'modus' } }
  }

  const { error: insFehler } = await tabelle().insert({
    tenant_id: tenantId, event_id: eventId, typ, objekt_id: idVon(ereignis.data?.object), livemode: !!ereignis.livemode,
  })
  if (insFehler) {
    if (insFehler.code !== '23505') return { http: 500, body: { fehler: 'Ereignis nicht protokolliert' } }
    const { data: alt, error: ladeFehler } = await tabelle().select('status, versuche').eq('event_id', eventId).maybeSingle()
    if (ladeFehler || !alt) return { http: 500, body: { fehler: 'Ereignis nicht ladbar' } }
    if (['verarbeitet', 'ignoriert'].includes((alt as R).status)) return { http: 200, body: { erhalten: true, doppelt: true } }
    // früherer Versuch gescheitert oder abgebrochen → erneut (Buchungen sind über ihre Referenzen geschützt)
    await tabelle().update({ status: 'in_arbeit', versuche: Number((alt as R).versuche ?? 1) + 1 }).eq('event_id', eventId)
  }

  try {
    const k = await ladeStripeKontext(admin, api, tenantId)
    const erg = await verarbeiteEreignis(k, ereignis)
    const { error } = await tabelle().update({ status: erg.status, fehler: erg.hinweis ?? null, verarbeitet_am: new Date().toISOString() }).eq('event_id', eventId)
    if (error) throw new Error('Ereignisstatus nicht gespeichert: ' + error.message)
    return { http: 200, body: { erhalten: true, status: erg.status, bewegungen: erg.bewegungen.length } }
  } catch (e) {
    const meldung = e instanceof Error ? e.message : String(e)
    console.error(`[Stripe-Webhook] ${typ} (${eventId}) nicht verarbeitet:`, meldung)
    await tabelle().update({ status: 'fehler', fehler: meldung.slice(0, 1000) }).eq('event_id', eventId)
    return { http: 500, body: { fehler: 'Ereignis nicht verarbeitet – Stripe stellt erneut zu' } }
  }
}

// ── Täglicher Abgleich / einmaliger Import ───────────────────────────────────

export type AbgleichErgebnis = {
  seit: string; geprueft: number; neuGebucht: number; nichtZugeordnet: number; offen: number; wartet: number
  nachtraeglichZugeordnet: number; fehler: string[]
}

/**
 * Alle Stripe-Bewegungen seit `seit` (JJJJ-MM-TT, Wiener Tag) mit der E&A abgleichen und fehlende buchen;
 * außerdem außerhalb von Stripe bezahlte Rechnungen melden und offene Zuordnungen erneut versuchen.
 */
export async function stripeAbgleich(admin: SupabaseClient, api: StripeApi, tenantId: string, seit: string): Promise<AbgleichErgebnis> {
  const k = await ladeStripeKontext(admin, api, tenantId)
  const abSek = Math.floor(new Date(`${seit}T00:00:00+01:00`).getTime() / 1000) - 3600   // großzügig: Sommer-/Winterzeit
  const erg: AbgleichErgebnis = { seit, geprueft: 0, neuGebucht: 0, nichtZugeordnet: 0, offen: 0, wartet: 0, nachtraeglichZugeordnet: 0, fehler: [] }

  const bewegungen = await api.liste('/balance_transactions', { created: { gte: abSek } }, 5000)
  const { data: bekannt, error } = await (admin.from('stripe_bewegungen') as Admin)
    .select('bt_id').eq('tenant_id', tenantId).gte('erstellt_am', new Date((abSek - 86400) * 1000).toISOString()).limit(10000)
  if (error) throw new Error('Gebuchte Bewegungen nicht ladbar: ' + error.message)
  const gebucht = new Set(((bekannt ?? []) as R[]).map(b => b.bt_id as string))

  // älteste zuerst (Stripe liefert die neuesten zuerst) – Zahlung vor ihrer Erstattung
  for (const bt of bewegungen.reverse()) {
    erg.geprueft++
    if (gebucht.has(bt.id)) continue
    try {
      const r = await verarbeiteBewegung(k, bt)
      if (r.status === 'gebucht') erg.neuGebucht++
      else if (r.status === 'nicht_zugeordnet') { erg.neuGebucht++; erg.nichtZugeordnet++ }
      else if (r.status === 'offen') erg.offen++
      else if (r.status === 'wartet') erg.wartet++
    } catch (e) { erg.fehler.push(`${bt.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }

  // Rechnungen, die außerhalb von Stripe bezahlt wurden (keine Bewegung)
  try {
    const rechnungen = await api.liste('/invoices', { status: 'paid', created: { gte: abSek - 45 * 86400 } }, 2000)
    for (const r of rechnungen) {
      if (!r.paid_out_of_band || Number(r.total ?? 0) === 0 || gebucht.has(`ohne_stripe:${r.id}`)) continue
      if (Number(r.status_transitions?.paid_at ?? 0) < abSek) continue
      const e = await verarbeiteEreignis(k, { type: 'invoice.paid', data: { object: { id: r.id } } })
      if (e.bewegungen.length > 0) erg.offen++
    }
  } catch (e) { erg.fehler.push(`Rechnungen ohne Stripe-Zahlung: ${e instanceof Error ? e.message : String(e)}`) }

  try { erg.nachtraeglichZugeordnet = await ordneOffeneZu(k) }
  catch (e) { erg.fehler.push(`Zuordnung: ${e instanceof Error ? e.message : String(e)}`) }
  return erg
}
