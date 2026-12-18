// ── Buchhaltung je Firma (Karte „Buchhaltung“ auf der Firmen-Detailseite) ─────
// Reine Rechenregeln, isomorph und ohne Datenbankzugriff (Test: scripts/tests/firma-buchhaltung.test.mjs).
// Vorbild: Kunden-/Lieferanten-Stammsatz der E&A Suite (Rechnungen, Eingangsrechnungen, Buchungen).

import { rund2 } from '../ea/types'

export type FirmaBuchung = {
  id: string
  typ: 'einnahme' | 'ausgabe'
  datum: string
  beschreibung: string
  kategorie: string | null
  belegnummer: string | null
  import_quelle: string | null
  betrag_netto: number
  betrag_brutto: number
  erfolgsneutral: boolean
  is_locked: boolean
}

export type FirmaRechnung = {
  id: string
  belegart: 'rechnung' | 'gutschrift'
  nummer: string | null
  status: string
  datum: string
  faellig_am: string | null
  summe_brutto: number
  bezahlt_betrag: number
}

export type FirmaEingangsrechnung = {
  id: string
  rechnungsnummer: string | null
  beschreibung: string
  status: 'offen' | 'bezahlt' | 'storniert'
  datum: string
  faellig_am: string
  betrag_brutto: number
}

export type BuchungsSummen = { anzahl: number; einnahmen: number; ausgaben: number; saldo: number }

export type FirmaKennzahlen = {
  gesamt: BuchungsSummen
  jahr: BuchungsSummen
  /** Gestellte bzw. teilbezahlte Ausgangsrechnungen: noch nicht bezahlter Betrag (brutto) */
  forderungen: number
  /** Offene Eingangsrechnungen (brutto) */
  verbindlichkeiten: number
}

/** Rechnung mit offenem Betrag? (Gutschriften und Entwürfe nie) */
export function rechnungOffen(r: Pick<FirmaRechnung, 'belegart' | 'status'>): boolean {
  return r.belegart === 'rechnung' && (r.status === 'gestellt' || r.status === 'teilbezahlt')
}

/** Noch nicht bezahlter Betrag einer Ausgangsrechnung */
export function offenerBetrag(r: FirmaRechnung): number {
  return rechnungOffen(r) ? Math.max(0, rund2(r.summe_brutto - r.bezahlt_betrag)) : 0
}

/** Fällig und nicht bezahlt? Vergleich als reines Datum (JJJJ-MM-TT) */
export function ueberfaellig(faellig: string | null, heute: string, offen: boolean): boolean {
  return offen && !!faellig && faellig < heute
}

function summen(buchungen: FirmaBuchung[]): BuchungsSummen {
  let einnahmen = 0, ausgaben = 0, anzahl = 0
  for (const b of buchungen) {
    // Einlagen/Entnahmen gehören nicht zum Geschäft mit der Firma
    if (b.erfolgsneutral) continue
    anzahl++
    if (b.typ === 'einnahme') einnahmen += b.betrag_brutto
    else ausgaben += b.betrag_brutto
  }
  return { anzahl, einnahmen: rund2(einnahmen), ausgaben: rund2(ausgaben), saldo: rund2(einnahmen - ausgaben) }
}

/** Kennzahlen der Karte: Summen (brutto) gesamt und im laufenden Jahr, offene Posten */
export function firmaKennzahlen(
  buchungen: FirmaBuchung[], rechnungen: FirmaRechnung[], eingang: FirmaEingangsrechnung[], heute: string,
): FirmaKennzahlen {
  const jahr = heute.slice(0, 4)
  return {
    gesamt: summen(buchungen),
    jahr: summen(buchungen.filter(b => b.datum.slice(0, 4) === jahr)),
    forderungen: rund2(rechnungen.reduce((s, r) => s + offenerBetrag(r), 0)),
    verbindlichkeiten: rund2(eingang.filter(e => e.status === 'offen').reduce((s, e) => s + e.betrag_brutto, 0)),
  }
}
