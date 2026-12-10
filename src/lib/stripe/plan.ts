// ── Stripe → E&A: reine Rechenregeln (KAN-448) ───────────────────────────────
// Bewusst ohne Importe und ohne Seiteneffekte (läuft in node:test ohne Bundler).
// Alle Beträge in Cent (ganze Zahlen) – erst beim Schreiben in die Datenbank
// wird durch 100 geteilt.
//
// Grundregel: Jede Stripe-Bewegung (Balance Transaction) verändert das Konto
// „Stripe“ in der Suite genau um ihren Nettobetrag (amount − fee). Damit steht
// das Konto immer auf dem Stripe-Guthaben und nach der Auszahlung auf 0.
//   Zahlung        → Einnahme (brutto = amount) + Ausgabe Zahlungsgebühr (fee)
//   Erstattung     → Einnahme mit negativem Betrag (Gegenbuchung am Tag der Erstattung)
//   Rückbuchung    → wie Erstattung, Gebühr der Bank als Ausgabe
//   Auszahlung     → Umbuchung Konto „Stripe“ → Bankkonto
//   Stripe-Gebühr  → Ausgabe Zahlungsgebühr

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>

export const UST_SAETZE = [0, 10, 13, 20]

export type ErloesArt = 'saas' | 'premium'
export type BewegungsArt = 'zahlung' | 'korrektur' | 'auszahlung' | 'rueckholung' | 'gebuehr' | 'unbekannt'

/** Kaufmännisch runden (halbe Werte weg von null – wie round(numeric) in Postgres) */
export function rundeGanz(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x)
}

/** USt in Cent aus Netto in Cent – exakt wie die GENERATED-Spalte ust_betrag (round(netto * satz / 100, 2)) */
export function ustCent(nettoCent: number, satz: number): number {
  const q = Math.abs(nettoCent) * satz
  const u = Math.floor((q + 50) / 100)
  return nettoCent < 0 ? -u : u
}

export function bruttoCent(nettoCent: number, satz: number): number {
  return nettoCent + ustCent(nettoCent, satz)
}

/**
 * Netto zu einem Bruttobetrag, sodass die Datenbank wieder genau dieses Brutto errechnet.
 * Manche Bruttobeträge sind bei gegebenem Satz nicht darstellbar (bei 20 % etwa jeder sechste
 * Centwert) – dann bleibt ein Rest von einem Cent, der als eigene Rundungszeile gebucht wird.
 */
export function nettoAusBrutto(brutto: number, satz: number): { netto: number; rest: number } {
  const n0 = rundeGanz(brutto / (1 + satz / 100))
  for (const d of [0, 1, -1, 2, -2]) {
    if (bruttoCent(n0 + d, satz) === brutto) return { netto: n0 + d, rest: 0 }
  }
  return { netto: n0, rest: brutto - bruttoCent(n0, satz) }
}

/** Steuersatz aus Steuer und Bemessungsgrundlage – nur die in der E&A zulässigen Sätze, sonst null */
export function ustSatzAus(nettoCent: number, steuerCent: number): number | null {
  if (steuerCent === 0) return 0
  if (nettoCent === 0) return null
  const pct = (steuerCent / nettoCent) * 100
  // Toleranz: ein Cent Rundung der Steuer, mindestens ein halber Prozentpunkt
  const toleranz = Math.max(0.5, (1 / Math.abs(nettoCent)) * 100 + 0.01)
  const naechster = UST_SAETZE.filter(s => s > 0).reduce((a, b) => (Math.abs(b - pct) < Math.abs(a - pct) ? b : a))
  return Math.abs(pct - naechster) <= toleranz ? naechster : null
}

export type RechnungsZeile = { netto: number; steuer: number; art: ErloesArt; satz: number | null }

/** Premium-Support-Position? Über die Preis-ID (STRIPE_PRICE_PREMIUM_SUPPORT) oder den Positionstext */
export function istPremiumSupport(zeile: R, premiumPreise: string[]): boolean {
  const preis = typeof zeile.price === 'string' ? zeile.price : zeile.price?.id ?? zeile.pricing?.price_details?.price ?? null
  if (preis && premiumPreise.includes(preis)) return true
  return /premium[\s-]*support/i.test(String(zeile.description ?? ''))
}

/** Positionen einer Stripe-Rechnung als Netto/Steuer je Zeile (Rabatte abgezogen, inklusive Steuer herausgerechnet) */
export function rechnungsZeilen(positionen: R[], premiumPreise: string[]): RechnungsZeile[] {
  return positionen.map(z => {
    const rabatt = ((z.discount_amounts ?? []) as R[]).reduce((s, d) => s + Number(d.amount ?? 0), 0)
    const steuern = (z.tax_amounts ?? []) as R[]
    const inklusive = steuern.filter(t => t.inclusive).reduce((s, t) => s + Number(t.amount ?? 0), 0)
    const steuer = steuern.reduce((s, t) => s + Number(t.amount ?? 0), 0)
    const netto = Number(z.amount ?? 0) - rabatt - inklusive
    return { netto, steuer, art: istPremiumSupport(z, premiumPreise) ? 'premium' : 'saas', satz: ustSatzAus(netto, steuer) }
  })
}

export type ErloesGruppe = { art: ErloesArt; satz: number; brutto: number }

/**
 * Positionen nach Erlösart und Steuersatz zusammenfassen. `gesamt` ist der Rechnungsbetrag laut
 * Stripe (total) – weichen die Zeilen davon ab (z. B. Steuer nur auf Rechnungsebene), wird die
 * Rechnung als eine Gruppe aus Gesamt und Steuer gebucht. `ustUnklar`: ein Steuersatz, den die
 * E&A nicht kennt (z. B. ausländischer Satz) – gebucht wird dann mit dem nächstliegenden Satz und
 * die Buchung zur Prüfung gemeldet.
 */
export function erloesGruppen(zeilen: RechnungsZeile[], gesamt: number, steuerGesamt: number): { gruppen: ErloesGruppe[]; ustUnklar: boolean } {
  let ustUnklar = false
  const naechster = (netto: number, steuer: number) => {
    const pct = netto === 0 ? 0 : (steuer / netto) * 100
    return UST_SAETZE.reduce((a, b) => (Math.abs(b - pct) < Math.abs(a - pct) ? b : a), 0)
  }
  const map = new Map<string, ErloesGruppe>()
  for (const z of zeilen) {
    let satz = z.satz
    if (satz == null) { ustUnklar = true; satz = naechster(z.netto, z.steuer) }
    const key = `${z.art}|${satz}`
    const g = map.get(key) ?? { art: z.art, satz, brutto: 0 }
    g.brutto += z.netto + z.steuer
    map.set(key, g)
  }
  let gruppen = [...map.values()].filter(g => g.brutto !== 0)
  const summe = gruppen.reduce((s, g) => s + g.brutto, 0)
  if (gruppen.length === 0 || summe !== gesamt) {
    // Zeilen erklären den Rechnungsbetrag nicht – als eine Gruppe aus den Rechnungssummen
    const netto = gesamt - steuerGesamt
    let satz = ustSatzAus(netto, steuerGesamt)
    if (satz == null) { ustUnklar = true; satz = naechster(netto, steuerGesamt) }
    const art: ErloesArt = zeilen.length > 0 && zeilen.every(z => z.art === 'premium') ? 'premium' : 'saas'
    gruppen = gesamt === 0 ? [] : [{ art, satz, brutto: gesamt }]
  }
  // feste Reihenfolge: software:112 vor Premium-Support, höherer Betrag zuerst (bestimmt die Buchungsreferenz)
  gruppen.sort((a, b) => (a.art === b.art ? Math.abs(b.brutto) - Math.abs(a.brutto) || b.satz - a.satz : a.art === 'saas' ? -1 : 1))
  return { gruppen, ustUnklar }
}

/**
 * Einen Betrag im Verhältnis der Gruppen verteilen (Teilzahlung, Erstattung). Rundungsreste gehen
 * an die größte Gruppe – die Summe stimmt immer genau.
 */
export function verteile(gruppen: ErloesGruppe[], betrag: number): ErloesGruppe[] {
  const summe = gruppen.reduce((s, g) => s + g.brutto, 0)
  if (gruppen.length === 0) return []
  if (summe === betrag) return gruppen.map(g => ({ ...g }))
  if (summe === 0) return [{ ...gruppen[0], brutto: betrag }]
  const teile = gruppen.map(g => ({ ...g, brutto: rundeGanz((g.brutto * betrag) / summe) }))
  const rest = betrag - teile.reduce((s, g) => s + g.brutto, 0)
  if (rest !== 0) {
    const groesste = teile.reduce((a, b) => (Math.abs(b.brutto) > Math.abs(a.brutto) ? b : a), teile[0])
    groesste.brutto += rest
  }
  return teile.filter(g => g.brutto !== 0)
}

export type BuchungsPlan = {
  /** Eindeutige Referenz (ea_transaktionen.bank_ref) – sichert gegen doppelte Buchung */
  ref: string
  typ: 'einnahme' | 'ausgabe'
  kategorie: ErloesArt | 'gebuehr'
  /** Netto in Cent (bei Erstattungen negativ) */
  netto: number
  satz: number
  zusatz?: 'rundung'
}

/**
 * Erlösbuchungen zu einem Bruttobetrag. `basisRef` ist die Referenz der ersten Gruppe
 * (z. B. stripe:in_…), weitere Gruppen hängen Erlösart und Satz an.
 */
export function erloesBuchungen(gruppen: ErloesGruppe[], basisRef: string): BuchungsPlan[] {
  const plan: BuchungsPlan[] = []
  gruppen.forEach((g, i) => {
    const ref = i === 0 ? basisRef : `${basisRef}:${g.art}-${g.satz}`
    const { netto, rest } = nettoAusBrutto(g.brutto, g.satz)
    plan.push({ ref, typ: 'einnahme', kategorie: g.art, netto, satz: g.satz })
    if (rest !== 0) plan.push({ ref: `${ref}:rundung`, typ: 'einnahme', kategorie: g.art, netto: rest, satz: 0, zusatz: 'rundung' })
  })
  return plan
}

/** Gebührenbuchung zu einer Bewegung (fee in Cent; negativ = Gebühr zurückerhalten) */
export function gebuehrBuchung(btId: string, fee: number): BuchungsPlan | null {
  if (!fee) return null
  return { ref: `stripe:fee:${btId}`, typ: 'ausgabe', kategorie: 'gebuehr', netto: fee, satz: 0 }
}

const ZAHLUNG = ['charge', 'payment']
const KORREKTUR = ['refund', 'payment_refund', 'payment_failure_refund', 'refund_failure', 'payment_reversal', 'payment_unreconciled']
const GEBUEHR = ['stripe_fee', 'tax_fee', 'network_cost', 'stripe_fx_fee', 'application_fee']

/** Einordnung einer Balance Transaction nach ihrem Typ (und bei „adjustment“ nach der Quelle) */
export function bewegungsArt(bt: { type?: string | null; source?: unknown }): BewegungsArt {
  const typ = String(bt.type ?? '')
  const quelle = typeof bt.source === 'string' ? bt.source : String((bt.source as R | null)?.id ?? '')
  if (ZAHLUNG.includes(typ)) return 'zahlung'
  if (KORREKTUR.includes(typ)) return 'korrektur'
  // Rückbuchung (Dispute): Betrag wird abgezogen bzw. bei gewonnenem Fall wieder gutgeschrieben
  if (typ === 'adjustment' && /^(dp_|du_)/.test(quelle)) return 'korrektur'
  if (typ === 'payout') return 'auszahlung'
  if (typ === 'payout_failure' || typ === 'payout_cancel') return 'rueckholung'
  if (GEBUEHR.includes(typ)) return 'gebuehr'
  return 'unbekannt'
}

/** Cent → Euro mit zwei Stellen (für die Datenbank) */
export function euro(cent: number): number {
  return rundeGanz(cent) / 100
}

/** Stripe-Zeitstempel (Sekunden) → Kalendertag in Wien */
export function tagWien(sekunden: number): string {
  const teile = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(sekunden * 1000))
  const t = (typ: string) => teile.find(p => p.type === typ)?.value ?? ''
  return `${t('year')}-${t('month')}-${t('day')}`
}

/** Erwartete Veränderung des Kontos „Stripe“ durch einen Plan (Cent) – muss dem Netto der Bewegung entsprechen */
export function kontoWirkung(buchungen: BuchungsPlan[], umbuchungCent = 0): number {
  return buchungen.reduce((s, b) => s + (b.typ === 'einnahme' ? 1 : -1) * bruttoCent(b.netto, b.satz), 0) + umbuchungCent
}
