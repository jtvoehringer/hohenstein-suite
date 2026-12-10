import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  bewegungsArt, bruttoCent, erloesBuchungen, erloesGruppen, gebuehrBuchung, kontoWirkung, nettoAusBrutto, rechnungsZeilen,
  tagWien, ustCent, ustSatzAus, verteile,
} from '@/lib/stripe/plan'
import { pruefeSignatur } from '@/lib/stripe/api'

const PREMIUM = ['price_premium']
const zeile = (amount, steuer, extra = {}) => ({ amount, tax_amounts: steuer == null ? [] : [{ amount: steuer, inclusive: false }], price: { id: 'price_basis' }, ...extra })

test('USt wie die Datenbank: halbe Cent weg von null', () => {
  assert.equal(ustCent(19900, 20), 3980)
  assert.equal(ustCent(8317, 20), 1663)       // 16,634 → 16,63
  assert.equal(ustCent(1, 13), 0)
  assert.equal(ustCent(4, 13), 1)             // 0,52 → 1
  assert.equal(ustCent(-8317, 20), -1663)
  assert.equal(bruttoCent(-19900, 20), -23880)
})

test('Netto aus Brutto trifft das Brutto genau – oder meldet den Rest', () => {
  for (let brutto = -3000; brutto <= 3000; brutto++) {
    for (const satz of [0, 10, 13, 20]) {
      const { netto, rest } = nettoAusBrutto(brutto, satz)
      assert.equal(bruttoCent(netto, satz) + rest, brutto, `brutto ${brutto} satz ${satz}`)
      assert.ok(Math.abs(rest) <= 1)
    }
  }
  assert.deepEqual(nettoAusBrutto(23880, 20), { netto: 19900, rest: 0 })
  assert.equal(Math.abs(nettoAusBrutto(3, 20).rest), 1)  // 3 Cent brutto gibt es bei 20 % nicht
})

test('Steuersatz nur aus den zulässigen Sätzen', () => {
  assert.equal(ustSatzAus(19900, 3980), 20)
  assert.equal(ustSatzAus(8317, 1663), 20)
  assert.equal(ustSatzAus(19900, 0), 0)        // Reverse Charge
  assert.equal(ustSatzAus(10000, 1900), null)  // 19 % kennt die E&A nicht
  assert.equal(ustSatzAus(10000, 1300), 13)
  assert.equal(ustSatzAus(7, 1), 13)           // Kleinstbetrag: nächstliegender Satz innerhalb der Rundung
  assert.equal(ustSatzAus(100000, 16000), null)
})

test('Rechnung Standard + Premium-Support: zwei Einnahmen, Summe = Zahlbetrag', () => {
  const zeilen = rechnungsZeilen([zeile(29900, 5980), zeile(9900, 1980, { price: { id: 'price_premium' } })], PREMIUM)
  const { gruppen, ustUnklar } = erloesGruppen(zeilen, 47760, 7960)
  assert.equal(ustUnklar, false)
  assert.deepEqual(gruppen, [{ art: 'saas', satz: 20, brutto: 35880 }, { art: 'premium', satz: 20, brutto: 11880 }])
  const plan = erloesBuchungen(gruppen, 'stripe:in_1')
  assert.deepEqual(plan.map(p => [p.ref, p.kategorie, p.netto, p.satz]), [
    ['stripe:in_1', 'saas', 29900, 20], ['stripe:in_1:premium-20', 'premium', 9900, 20],
  ])
  const gebuehr = gebuehrBuchung('txn_1', 741)
  assert.equal(kontoWirkung([...plan, gebuehr]), 47760 - 741)   // = Netto der Stripe-Bewegung
})

test('Premium-Support auch über den Positionstext; Rabatt und inklusive Steuer', () => {
  const z = rechnungsZeilen([
    { amount: 9900, description: 'Anteilig: Premium-Support software:112', tax_amounts: [{ amount: 1980, inclusive: false }] },
    { amount: 23880, discount_amounts: [{ amount: 2388 }], tax_amounts: [{ amount: 3582, inclusive: true }], price: { id: 'price_basis' } },
  ], [])
  assert.equal(z[0].art, 'premium')
  assert.deepEqual(z[1], { netto: 17910, steuer: 3582, art: 'saas', satz: 20 })
})

test('Anteilige Positionen (Gutschrift und Belastung) landen in einer Gruppe', () => {
  const zeilen = rechnungsZeilen([zeile(-8317, -1663), zeile(29900, 5980)], PREMIUM)
  const { gruppen } = erloesGruppen(zeilen, 25900, 4317)
  assert.deepEqual(gruppen, [{ art: 'saas', satz: 20, brutto: 25900 }])
  const plan = erloesBuchungen(gruppen, 'stripe:in_2')
  assert.equal(kontoWirkung(plan), 25900)
})

test('Steuer nur auf Rechnungsebene bzw. unbekannter Satz', () => {
  const ohneZeilenSteuer = erloesGruppen(rechnungsZeilen([zeile(19900, null)], PREMIUM), 23880, 3980)
  assert.deepEqual(ohneZeilenSteuer, { gruppen: [{ art: 'saas', satz: 20, brutto: 23880 }], ustUnklar: false })
  const deutsch = erloesGruppen(rechnungsZeilen([zeile(10000, 1900)], PREMIUM), 11900, 1900)
  assert.equal(deutsch.ustUnklar, true)
  assert.equal(deutsch.gruppen[0].satz, 20)
  assert.deepEqual(erloesGruppen([], 0, 0), { gruppen: [], ustUnklar: false })
})

test('Erstattung: volle Erstattung hebt die Zahlung genau auf, Teilerstattung im Verhältnis', () => {
  const gruppen = [{ art: 'saas', satz: 20, brutto: 35880 }, { art: 'premium', satz: 20, brutto: 11880 }]
  const zahlung = erloesBuchungen(gruppen, 'stripe:in_1')
  const voll = erloesBuchungen(verteile(gruppen, -47760), 'stripe:txn_r')
  assert.equal(kontoWirkung(zahlung) + kontoWirkung(voll), 0)
  assert.deepEqual(voll.map(p => p.netto), [-29900, -9900])
  const teil = verteile(gruppen, -10000)
  assert.equal(teil.reduce((s, g) => s + g.brutto, 0), -10000)
  assert.equal(kontoWirkung(erloesBuchungen(teil, 'stripe:txn_t')), -10000)
})

test('Verteilen: Summe stimmt immer, auch bei krummen Beträgen', () => {
  const gruppen = [{ art: 'saas', satz: 20, brutto: 3333 }, { art: 'premium', satz: 20, brutto: 3333 }, { art: 'saas', satz: 0, brutto: 3334 }]
  for (const betrag of [1, 7, 9999, -5001, 10000]) {
    const teile = verteile(gruppen, betrag)
    assert.equal(teile.reduce((s, g) => s + g.brutto, 0), betrag)
    assert.equal(kontoWirkung(erloesBuchungen(teile, 'x')), betrag)
  }
})

test('Rundungsrest wird als eigene Zeile mit 0 % gebucht', () => {
  const plan = erloesBuchungen([{ art: 'saas', satz: 20, brutto: 3 }], 'stripe:in_3')
  assert.deepEqual(plan.map(p => [p.ref, p.netto, p.satz, p.zusatz]), [['stripe:in_3', 3, 20, undefined], ['stripe:in_3:rundung', -1, 0, 'rundung']])
  assert.equal(kontoWirkung(plan), 3)
})

test('Einordnung der Bewegungen', () => {
  assert.equal(bewegungsArt({ type: 'charge', source: 'ch_1' }), 'zahlung')
  assert.equal(bewegungsArt({ type: 'payment', source: 'py_1' }), 'zahlung')            // SEPA
  assert.equal(bewegungsArt({ type: 'refund', source: 're_1' }), 'korrektur')
  assert.equal(bewegungsArt({ type: 'payment_failure_refund', source: 'py_1' }), 'korrektur')
  assert.equal(bewegungsArt({ type: 'adjustment', source: { id: 'dp_1' } }), 'korrektur')
  assert.equal(bewegungsArt({ type: 'adjustment', source: 'xyz' }), 'unbekannt')
  assert.equal(bewegungsArt({ type: 'payout', source: 'po_1' }), 'auszahlung')
  assert.equal(bewegungsArt({ type: 'payout_failure', source: 'po_1' }), 'rueckholung')
  assert.equal(bewegungsArt({ type: 'stripe_fee' }), 'gebuehr')
  assert.equal(bewegungsArt({ type: 'topup' }), 'unbekannt')
})

test('Kalendertag in Wien, nicht UTC', () => {
  assert.equal(tagWien(Date.UTC(2026, 11, 31, 23, 30) / 1000), '2027-01-01')   // 00:30 in Wien
  assert.equal(tagWien(Date.UTC(2026, 5, 30, 21, 59) / 1000), '2026-06-30')    // Sommerzeit 23:59
  assert.equal(tagWien(Date.UTC(2026, 5, 30, 22, 0) / 1000), '2026-07-01')
})

test('Webhook-Signatur: gültig, verfälscht, zu alt', () => {
  const secret = 'whsec_test', text = '{"id":"evt_1"}', t = 1_800_000_000
  const sig = createHmac('sha256', secret).update(`${t}.${text}`).digest('hex')
  assert.equal(pruefeSignatur(text, `t=${t},v1=${sig}`, secret, 300, t + 10), true)
  assert.equal(pruefeSignatur(text, `t=${t},v1=falsch,v1=${sig}`, secret, 300, t), true)   // Secret-Wechsel: mehrere v1
  assert.equal(pruefeSignatur(text + ' ', `t=${t},v1=${sig}`, secret, 300, t), false)
  assert.equal(pruefeSignatur(text, `t=${t},v1=${sig}`, 'whsec_anders', 300, t), false)
  assert.equal(pruefeSignatur(text, `t=${t},v1=${sig}`, secret, 300, t + 301), false)
  assert.equal(pruefeSignatur(text, '', secret), false)
  assert.equal(pruefeSignatur(text, `t=${t},v1=${sig}`, ''), false)
})
