// Ablauf KAN-448 von Ereignis bis Buchung – mit Attrappen für Supabase und Stripe.
// Deckt die Fertig-Kriterien des Tickets: Zahlung → Einnahme mit Beleg, USt und Firma; Gebühr und
// Auszahlung → Konto „Stripe“ auf 0; Erstattung als Gegenbuchung; doppeltes Ereignis → eine Buchung;
// Zahlung ohne Firma → „nicht zugeordnet“ samt Aufgabe.
import test from 'node:test'
import assert from 'node:assert/strict'
import { empfangeEreignis, stripeAbgleich } from '@/lib/stripe/ereignisse'
import { findeFirma, ladeStripeKontext, ordneOffeneZu } from '@/lib/stripe/buchen'
import { grunddaten, kontoSaldo, stripeAttrappe, supabaseAttrappe, TENANT } from './attrappen.mjs'

const T0 = Date.UTC(2026, 11, 10, 9, 0) / 1000   // 10.12.2026 10:00 Wien
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])
globalThis.fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => PDF.buffer })

function stripeWelt({ kundeMeta = { tenant_id: '097f67ed-381e-4bb3-952e-758aa9d3a501', kundennummer: 'S112-AT-20001' } } = {}) {
  const objekte = {
    '/customers/cus_1': { id: 'cus_1', name: 'Weingut Muster', metadata: kundeMeta },
    '/invoices/in_1': {
      id: 'in_1', number: 'HPS-0001', customer: 'cus_1', customer_name: 'Weingut Muster', total: 47760, tax: 7960, charge: 'ch_1',
      invoice_pdf: 'https://pay.stripe.com/invoice/in_1/pdf', hosted_invoice_url: 'https://invoice.stripe.com/i/in_1',
      lines: { has_more: false, data: [
        { amount: 29900, price: { id: 'price_standard' }, tax_amounts: [{ amount: 5980, inclusive: false }] },
        { amount: 9900, price: { id: 'price_premium' }, description: 'Premium-Support', tax_amounts: [{ amount: 1980, inclusive: false }] },
      ] },
    },
    '/charges/ch_1': { id: 'ch_1', amount: 47760, invoice: 'in_1', customer: 'cus_1', balance_transaction: 'txn_zahlung', status: 'succeeded' },
    '/balance_transactions/txn_zahlung': { id: 'txn_zahlung', type: 'charge', source: 'ch_1', amount: 47760, fee: 741, net: 47019, currency: 'eur', created: T0 },
    '/payouts/po_1': { id: 'po_1', status: 'paid', arrival_date: Date.UTC(2026, 11, 14) / 1000, balance_transaction: 'txn_auszahlung', failure_balance_transaction: null },
    '/balance_transactions/txn_auszahlung': { id: 'txn_auszahlung', type: 'payout', source: 'po_1', amount: -47019, fee: 0, net: -47019, currency: 'eur', created: T0 + 86400 },
    '/refunds/re_1': { id: 're_1', charge: 'ch_1', balance_transaction: 'txn_erstattung', failure_balance_transaction: null },
    '/balance_transactions/txn_erstattung': { id: 'txn_erstattung', type: 'refund', source: 're_1', amount: -47760, fee: 0, net: -47760, currency: 'eur', created: T0 + 2 * 86400 },
  }
  return objekte
}
const ereignis = (id, type, objektId, livemode = false) => ({ id, type, livemode, data: { object: { id: objektId } } })

test('Zahlung: zwei Einnahmen mit Firma, USt, Rechnungsnummer und Beleg – Gebühr als Ausgabe', async () => {
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(stripeWelt())
  const antwort = await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(antwort.http, 200)

  const tx = db.tabellen.ea_transaktionen
  assert.deepEqual(tx.map(t => [t.typ, t.kategorie_id, t.betrag_netto, t.ust_satz, t.bank_ref, t.firma_id, t.belegnummer, t.datum]), [
    ['einnahme', 'kat_saas', 299, 20, 'stripe:in_1', 'firma_1', 'HPS-0001', '2026-12-10'],
    ['einnahme', 'kat_premium', 99, 20, 'stripe:in_1:premium-20', 'firma_1', 'HPS-0001', '2026-12-10'],
    ['ausgabe', 'kat_gebuehr', 7.41, 0, 'stripe:fee:txn_zahlung', null, null, '2026-12-10'],
  ])
  assert.ok(tx.every(t => t.konto_id === 'konto_stripe' && t.import_quelle === 'stripe'))
  assert.equal(kontoSaldo(db.tabellen, 'konto_stripe'), 47019)
  // Beleg: ein PDF, an beiden Einnahmen
  assert.equal(db.dateien.length, 1)
  assert.deepEqual(db.tabellen.ea_belege.map(b => [b.ea_transaktion_id, b.dateiname, b.status]), [
    [tx[0].id, 'Stripe-Rechnung_HPS-0001.pdf', 'verbucht'], [tx[1].id, 'Stripe-Rechnung_HPS-0001.pdf', 'verbucht'],
  ])
  // Stripe-Kunde wurde automatisch an der Firma gespeichert
  assert.equal(db.tabellen.firmen[0].stripe_customer_id, 'cus_1')
  assert.deepEqual(db.tabellen.stripe_bewegungen.map(b => [b.bt_id, b.art, b.status, b.firma_id, b.betrag, b.gebuehr]), [['txn_zahlung', 'zahlung', 'gebucht', 'firma_1', 477.6, 7.41]])
  assert.equal(db.tabellen.aufgaben.length, 0)
  assert.equal(db.tabellen.stripe_ereignisse[0].status, 'verarbeitet')
})

test('Dasselbe Ereignis zweimal zugestellt: nur eine Buchung', async () => {
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(stripeWelt())
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  const aufrufeVorher = api.aufrufe.length
  const zweite = await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.deepEqual([zweite.http, zweite.body.doppelt], [200, true])
  assert.equal(api.aufrufe.length, aufrufeVorher)   // nicht einmal bei Stripe nachgefragt
  // auch ein zweites Ereignis zur selben Zahlung (invoice.payment_succeeded) bucht nichts doppelt
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_2', 'invoice.payment_succeeded', 'in_1'))
  assert.equal(db.tabellen.ea_transaktionen.length, 3)
  assert.equal(db.tabellen.ea_belege.length, 2)
  assert.equal(db.tabellen.stripe_bewegungen.length, 1)
})

test('Gebühr und Auszahlung: Konto „Stripe“ steht nach der Auszahlung auf 0', async () => {
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(stripeWelt())
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_3', 'payout.paid', 'po_1'))
  assert.deepEqual(db.tabellen.konto_umbuchungen.map(u => [u.von_konto_id, u.nach_konto_id, u.betrag, u.datum, u.stripe_ref]),
    [['konto_stripe', 'konto_bank', 470.19, '2026-12-14', 'stripe:txn_auszahlung']])
  assert.equal(kontoSaldo(db.tabellen, 'konto_stripe'), 0)
  assert.equal(kontoSaldo(db.tabellen, 'konto_bank'), 47019)
})

test('Auszahlung noch unterwegs: wartet, der Abgleich bucht sie später', async () => {
  const welt = stripeWelt()
  welt['/payouts/po_1'].status = 'in_transit'
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(welt, { '/balance_transactions': () => [welt['/balance_transactions/txn_auszahlung'], welt['/balance_transactions/txn_zahlung']] })
  let erg = await stripeAbgleich(db.admin, api, TENANT, '2026-12-01')
  assert.deepEqual([erg.neuGebucht, erg.wartet, erg.fehler], [1, 1, []])
  assert.equal(db.tabellen.konto_umbuchungen.length, 0)
  welt['/payouts/po_1'].status = 'paid'
  erg = await stripeAbgleich(db.admin, api, TENANT, '2026-12-01')
  assert.deepEqual([erg.neuGebucht, erg.wartet], [1, 0])
  assert.equal(kontoSaldo(db.tabellen, 'konto_stripe'), 0)
})

test('Erstattung erscheint als Gegenbuchung am Tag der Erstattung', async () => {
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(stripeWelt(), { '/refunds': [{ id: 're_1', balance_transaction: 'txn_erstattung' }] })
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_4', 'charge.refunded', 'ch_1'))
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_5', 'refund.created', 're_1'))   // zweites Ereignis zur selben Erstattung
  const gegen = db.tabellen.ea_transaktionen.filter(t => t.betrag_netto < 0)
  assert.deepEqual(gegen.map(t => [t.typ, t.kategorie_id, t.betrag_netto, t.ust_satz, t.datum, t.firma_id, t.bank_ref]), [
    ['einnahme', 'kat_saas', -299, 20, '2026-12-12', 'firma_1', 'stripe:txn_erstattung'],
    ['einnahme', 'kat_premium', -99, 20, '2026-12-12', 'firma_1', 'stripe:txn_erstattung:premium-20'],
  ])
  assert.match(gegen[0].beschreibung, /^Erstattung software:112 Weingut Muster – Rechnung HPS-0001/)
  // die ursprüngliche Buchung bleibt unverändert; am Konto bleibt die nicht erstattete Gebühr als Minus
  assert.equal(db.tabellen.ea_transaktionen.find(t => t.bank_ref === 'stripe:in_1').betrag_netto, 299)
  assert.equal(kontoSaldo(db.tabellen, 'konto_stripe'), -741)
})

test('Abgeschlossener Zeitraum: Buchung am heutigen Tag, nie im gesperrten Monat', async () => {
  const welt = stripeWelt()
  welt['/balance_transactions/txn_zahlung'].created = Date.UTC(2026, 9, 15, 9, 0) / 1000   // 15.10.2026, Monat abgeschlossen
  const db = supabaseAttrappe(grunddaten(), { zeitraumOffen: tag => !tag.startsWith('2026-10') })
  await empfangeEreignis(db.admin, stripeAttrappe(welt), TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  const tx = db.tabellen.ea_transaktionen
  assert.ok(tx.length === 3 && tx.every(t => !t.datum.startsWith('2026-10')))
  assert.match(tx[0].notizen, /Ursprüngliches Datum 15\.10\.2026/)
  assert.match(db.tabellen.stripe_bewegungen[0].hinweis, /Zeitraum 15\.10\.2026 ist abgeschlossen/)
})

test('Zahlung ohne Firma: gebucht, „nicht zugeordnet“ samt Aufgabe – nach dem Verknüpfen nachgezogen', async () => {
  const start = grunddaten()
  start.firmen[0].s112_tenant_id = null
  start.firmen[0].produkte = []
  const db = supabaseAttrappe(start)
  const api = stripeAttrappe(stripeWelt())
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(db.tabellen.ea_transaktionen.length, 3)
  assert.ok(db.tabellen.ea_transaktionen.every(t => t.firma_id == null))
  const bewegung = db.tabellen.stripe_bewegungen[0]
  assert.deepEqual([bewegung.status, bewegung.stripe_customer_id, bewegung.buchung_ref], ['nicht_zugeordnet', 'cus_1', 'stripe:in_1'])
  assert.equal(db.tabellen.aufgaben.length, 1)
  assert.match(db.tabellen.aufgaben[0].titel, /^Stripe-Zahlung nicht zugeordnet: Weingut Muster/)
  assert.equal(bewegung.aufgabe_id, db.tabellen.aufgaben[0].id)

  // Firma wird verknüpft (Seite software:112 → Mandanten) → Buchungen, Bewegung und Aufgabe ziehen nach
  db.tabellen.firmen[0].stripe_customer_id = 'cus_1'
  const zugeordnet = await ordneOffeneZu(await ladeStripeKontext(db.admin, api, TENANT))
  assert.equal(zugeordnet, 1)
  assert.deepEqual(db.tabellen.ea_transaktionen.map(t => t.firma_id), ['firma_1', 'firma_1', null])   // Gebühr bleibt ohne Firma
  assert.equal(db.tabellen.stripe_bewegungen[0].status, 'gebucht')
  assert.equal(db.tabellen.aufgaben[0].status, 'erledigt')
})

test('Zweiter Stripe-Kunde derselben Firma: von Hand zugeordnet, die erste Verknüpfung bleibt, später erkennt ihn die Suite wieder', async () => {
  const start = grunddaten()
  start.firmen[0].s112_tenant_id = null
  start.firmen[0].produkte = []
  start.firmen[0].stripe_customer_id = 'cus_anderer'   // die Firma hat schon einen anderen Stripe-Kunden
  const db = supabaseAttrappe(start)
  const api = stripeAttrappe(stripeWelt())
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(db.tabellen.stripe_bewegungen[0].status, 'nicht_zugeordnet')

  const k = await ladeStripeKontext(db.admin, api, TENANT)
  const zugeordnet = await ordneOffeneZu(k, { kundeId: 'cus_1', firma: { id: 'firma_1', name: 'Weingut Muster', accountManager: null } })
  assert.equal(zugeordnet, 1)
  assert.equal(db.tabellen.stripe_bewegungen[0].firma_id, 'firma_1')
  assert.equal(db.tabellen.firmen[0].stripe_customer_id, 'cus_anderer')

  // Nächste Bewegung desselben Kunden: Firma über die frühere Zuordnung
  const firma = await findeFirma(k, 'cus_1', { id: 'cus_1', metadata: {} })
  assert.equal(firma?.id, 'firma_1')
})

test('Zuordnung über die Kundennummer, wenn der Mandant nicht verknüpft ist', async () => {
  const start = grunddaten()
  start.firmen[0].s112_tenant_id = null
  const db = supabaseAttrappe(start)
  await empfangeEreignis(db.admin, stripeAttrappe(stripeWelt({ kundeMeta: { kundennummer: 'S112-AT-20001' } })), TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(db.tabellen.stripe_bewegungen[0].status, 'gebucht')
  assert.equal(db.tabellen.firmen[0].stripe_customer_id, 'cus_1')
})

test('Fehlgeschlagene Zahlung: keine Buchung, Aktivität je Versuch, Aufgabe nur einmal je Rechnung', async () => {
  const welt = stripeWelt()
  Object.assign(welt['/invoices/in_1'], { amount_due: 47760, attempt_count: 1, next_payment_attempt: T0 + 3 * 86400 })
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(welt)
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_f1', 'invoice.payment_failed', 'in_1'))
  welt['/invoices/in_1'].attempt_count = 2
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_f2', 'invoice.payment_failed', 'in_1'))
  assert.equal(db.tabellen.ea_transaktionen.length, 0)
  assert.equal(db.tabellen.aktivitaeten.length, 2)
  assert.equal(db.tabellen.aktivitaeten[0].firma_id, 'firma_1')
  assert.equal(db.tabellen.aufgaben.length, 1)
  assert.deepEqual([db.tabellen.aufgaben[0].verantwortlich_id, db.tabellen.aufgaben[0].fuer_alle, db.tabellen.aufgaben[0].bereich], ['user_paul', false, 'crm'])
})

test('Fehler beim Buchen: 500, Ereignis als Fehler vermerkt – die erneute Zustellung bucht vollständig', async () => {
  const welt = stripeWelt()
  const bt = welt['/balance_transactions/txn_zahlung']
  delete welt['/balance_transactions/txn_zahlung']
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(welt)
  const erste = await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(erste.http, 500)
  assert.equal(db.tabellen.stripe_ereignisse[0].status, 'fehler')
  assert.equal(db.tabellen.ea_transaktionen.length, 0)
  welt['/balance_transactions/txn_zahlung'] = bt
  const zweite = await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(zweite.http, 200)
  assert.deepEqual([db.tabellen.stripe_ereignisse[0].status, db.tabellen.stripe_ereignisse[0].versuche], ['verarbeitet', 2])
  assert.equal(db.tabellen.ea_transaktionen.length, 3)
})

test('Testereignis am Live-Schlüssel wird nicht gebucht', async () => {
  const db = supabaseAttrappe(grunddaten())
  const antwort = await empfangeEreignis(db.admin, stripeAttrappe(stripeWelt(), {}, true), TENANT, ereignis('evt_t', 'invoice.paid', 'in_1', false))
  assert.deepEqual([antwort.http, antwort.body.ignoriert], [200, 'modus'])
  assert.equal(db.tabellen.ea_transaktionen.length, 0)
  assert.equal(db.tabellen.stripe_ereignisse[0].status, 'ignoriert')
})

test('Abgleich: holt einen verlorenen Webhook nach, zweiter Lauf bucht nichts mehr', async () => {
  const welt = stripeWelt()
  const db = supabaseAttrappe(grunddaten())
  const alle = () => [welt['/balance_transactions/txn_erstattung'], welt['/balance_transactions/txn_auszahlung'], welt['/balance_transactions/txn_zahlung']]
  const api = stripeAttrappe(welt, { '/balance_transactions': alle })
  const erster = await stripeAbgleich(db.admin, api, TENANT, '2026-12-01')
  assert.deepEqual([erster.geprueft, erster.neuGebucht, erster.fehler], [3, 3, []])
  assert.equal(db.tabellen.ea_transaktionen.length, 5)
  assert.equal(db.tabellen.konto_umbuchungen.length, 1)
  assert.equal(kontoSaldo(db.tabellen, 'konto_stripe'), 47019 - 47019 - 47760)
  const zweiter = await stripeAbgleich(db.admin, api, TENANT, '2026-12-01')
  assert.equal(zweiter.neuGebucht, 0)
  assert.equal(db.tabellen.ea_transaktionen.length, 5)
})

test('Außerhalb von Stripe bezahlte Rechnung: keine Buchung am Konto „Stripe“, aber eine Aufgabe', async () => {
  const welt = stripeWelt()
  Object.assign(welt['/invoices/in_1'], { charge: null, paid_out_of_band: true, status_transitions: { paid_at: T0 } })
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(welt)
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  await empfangeEreignis(db.admin, api, TENANT, ereignis('evt_2', 'invoice.payment_succeeded', 'in_1'))
  assert.equal(db.tabellen.ea_transaktionen.length, 0)
  assert.deepEqual(db.tabellen.stripe_bewegungen.map(b => [b.art, b.status, b.betrag]), [['ohne_stripe', 'offen', 477.6]])
  assert.equal(db.tabellen.aufgaben.length, 1)
})

test('Unbekannte Bewegung und fehlende Einrichtung', async () => {
  const welt = stripeWelt()
  welt['/balance_transactions/txn_x'] = { id: 'txn_x', type: 'topup', source: 'tu_1', amount: 5000, fee: 0, net: 5000, currency: 'eur', created: T0 }
  const db = supabaseAttrappe(grunddaten())
  const api = stripeAttrappe(welt, { '/balance_transactions': () => [welt['/balance_transactions/txn_x']] })
  const erg = await stripeAbgleich(db.admin, api, TENANT, '2026-12-01')
  assert.equal(erg.offen, 1)
  assert.equal(db.tabellen.ea_transaktionen.length, 0)
  assert.match(db.tabellen.aufgaben[0].titel, /von Hand buchen/)

  const leer = supabaseAttrappe({ ...grunddaten(), ea_kategorien: [] })
  const antwort = await empfangeEreignis(leer.admin, stripeAttrappe(stripeWelt()), TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  assert.equal(antwort.http, 500)
  assert.match(leer.tabellen.stripe_ereignisse[0].fehler, /E&A-Kategorie fehlt/)
})

test('Stripe-Gebühr trägt das Kennzeichen Reverse Charge, Einnahmen nicht', async () => {
  const db = supabaseAttrappe(grunddaten())
  await empfangeEreignis(db.admin, stripeAttrappe(stripeWelt()), TENANT, ereignis('evt_1', 'invoice.paid', 'in_1'))
  const gebuehr = db.tabellen.ea_transaktionen.filter(t => t.typ === 'ausgabe')
  assert.equal(gebuehr.length, 1)
  assert.deepEqual([gebuehr[0].reverse_charge, gebuehr[0].ust_satz], [true, 0])
  assert.ok(db.tabellen.ea_transaktionen.filter(t => t.typ === 'einnahme').every(t => t.reverse_charge === false))
})
