// Karte „Buchhaltung“ im Firmen-Account: Summen und offene Posten aus den der Firma zugeordneten Belegen
import test from 'node:test'
import assert from 'node:assert/strict'
import { firmaKennzahlen, offenerBetrag, rechnungOffen, ueberfaellig } from '@/lib/crm/firmaBuchhaltung'

const b = (typ, datum, brutto, extra = {}) => ({
  id: `${typ}-${datum}-${brutto}`, typ, datum, beschreibung: '', kategorie: null, belegnummer: null, import_quelle: 'manuell',
  betrag_netto: brutto, betrag_brutto: brutto, erfolgsneutral: false, is_locked: false, ...extra,
})
const r = (status, brutto, bezahlt = 0, belegart = 'rechnung') => ({
  id: `${status}-${brutto}`, belegart, nummer: 'RE-1', status, datum: '2026-11-01', faellig_am: '2026-11-15', summe_brutto: brutto, bezahlt_betrag: bezahlt,
})
const e = (status, brutto) => ({ id: `${status}-${brutto}`, rechnungsnummer: null, beschreibung: 'x', status, datum: '2026-11-01', faellig_am: '2026-11-15', betrag_brutto: brutto })

test('Summen brutto gesamt und im laufenden Jahr, Einlagen/Entnahmen zählen nicht', () => {
  const k = firmaKennzahlen([
    b('einnahme', '2026-03-01', 120), b('ausgabe', '2026-04-01', 0.3), b('einnahme', '2025-12-31', 100),
    b('ausgabe', '2026-05-01', 1000, { erfolgsneutral: true }),
  ], [], [], '2026-12-18')
  assert.deepEqual(k.gesamt, { anzahl: 3, einnahmen: 220, ausgaben: 0.3, saldo: 219.7 })
  assert.deepEqual(k.jahr, { anzahl: 2, einnahmen: 120, ausgaben: 0.3, saldo: 119.7 })
})

test('Forderungen: nur gestellte bzw. teilbezahlte Rechnungen mit Restbetrag, keine Gutschrift', () => {
  assert.equal(rechnungOffen(r('gestellt', 100)), true)
  assert.equal(rechnungOffen(r('teilbezahlt', 100)), true)
  assert.equal(rechnungOffen(r('bezahlt', 100, 100)), false)
  assert.equal(rechnungOffen(r('entwurf', 100)), false)
  assert.equal(rechnungOffen(r('gestellt', 50, 0, 'gutschrift')), false)
  assert.equal(offenerBetrag(r('teilbezahlt', 100.1, 40.05)), 60.05)
  const k = firmaKennzahlen([], [r('gestellt', 100), r('teilbezahlt', 100, 30), r('storniert', 500), r('gestellt', 20, 0, 'gutschrift')], [], '2026-12-18')
  assert.equal(k.forderungen, 170)
})

test('Verbindlichkeiten: nur offene Eingangsrechnungen', () => {
  const k = firmaKennzahlen([], [], [e('offen', 12.5), e('offen', 7.5), e('bezahlt', 99), e('storniert', 50)], '2026-12-18')
  assert.equal(k.verbindlichkeiten, 20)
})

test('Überfällig nur, wenn offen und Fälligkeit vor heute', () => {
  assert.equal(ueberfaellig('2026-12-17', '2026-12-18', true), true)
  assert.equal(ueberfaellig('2026-12-18', '2026-12-18', true), false)
  assert.equal(ueberfaellig('2026-12-01', '2026-12-18', false), false)
  assert.equal(ueberfaellig(null, '2026-12-18', true), false)
})
