// ── Stripe → E&A: Bewegungen buchen (server-only, Service-Role) ──────────────
// KAN-448. Verarbeitet eine Stripe-Bewegung (Balance Transaction) genau einmal:
// Einnahme je Erlösart/Steuersatz, Gebühr, Erstattung als Gegenbuchung, Auszahlung
// als Umbuchung. Jede Buchung trägt eine eindeutige Referenz (bank_ref bzw.
// stripe_ref) – ein zweiter Lauf (Webhook erneut zugestellt, täglicher Abgleich)
// findet sie und bucht nichts doppelt. Rechenregeln: ./plan.ts.
import type { SupabaseClient } from '@supabase/supabase-js'
import { heuteWien, tagText } from '@/lib/datum/wien'
import { s112Admin, s112Konfiguriert } from '@/lib/s112/admin'
import { idVon, type StripeApi } from './api'
import {
  bewegungsArt, erloesBuchungen, erloesGruppen, euro, gebuehrBuchung, kontoWirkung, rechnungsZeilen, tagWien, verteile,
  type BewegungsArt, type BuchungsPlan, type ErloesGruppe,
} from './plan'
import { aufgabeAnlegen } from './aufgabe'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

export const KATEGORIE_NAMEN = {
  saas: 'SaaS Erlöse software:112',
  premium: 'Erlöse aus Premium-Support software:112',
  gebuehr: 'Zahlungsgebühren',
} as const

export type StripeKontext = {
  admin: SupabaseClient
  tenantId: string
  api: StripeApi
  kategorien: Record<keyof typeof KATEGORIE_NAMEN, string>
  stripeKontoId: string
  bankKontoId: string | null
  premiumPreise: string[]
}

/** Mandant, in den Stripe bucht (ein Stripe-Konto = ein Mandant; Standard: Hohenstein Partner OG) */
export function stripeTenantId(): string {
  return (process.env.STRIPE_TENANT_ID ?? '').trim() || '11111111-1111-4111-8111-111111111111'
}

/** Kategorien und Konten laden – fehlt etwas, wird nicht gebucht (klare Fehlermeldung statt halber Buchung) */
export async function ladeStripeKontext(admin: SupabaseClient, api: StripeApi, tenantId = stripeTenantId()): Promise<StripeKontext> {
  const [{ data: kat, error: katFehler }, { data: einst, error: einstFehler }] = await Promise.all([
    (admin.from('ea_kategorien') as Admin).select('id, name').eq('tenant_id', tenantId).in('name', Object.values(KATEGORIE_NAMEN)),
    (admin.from('tenant_einstellungen') as Admin).select('stripe_konto_id, stripe_bank_konto_id').eq('tenant_id', tenantId).maybeSingle(),
  ])
  if (katFehler) throw new Error('Kategorien nicht ladbar: ' + katFehler.message)
  if (einstFehler) throw new Error('Einstellungen nicht ladbar: ' + einstFehler.message)
  const id = (name: string) => ((kat ?? []) as R[]).find(k => k.name === name)?.id as string | undefined
  const kategorien = { saas: id(KATEGORIE_NAMEN.saas), premium: id(KATEGORIE_NAMEN.premium), gebuehr: id(KATEGORIE_NAMEN.gebuehr) }
  const fehlend = Object.entries(kategorien).filter(([, v]) => !v).map(([k]) => KATEGORIE_NAMEN[k as keyof typeof KATEGORIE_NAMEN])
  if (fehlend.length > 0) throw new Error(`E&A-Kategorie fehlt: ${fehlend.join(', ')} (Buchhaltung → Kategorien)`)
  const stripeKontoId = (einst as R | null)?.stripe_konto_id as string | undefined
  if (!stripeKontoId) throw new Error('Konto „Stripe“ ist nicht hinterlegt (tenant_einstellungen.stripe_konto_id).')
  return {
    admin, tenantId, api,
    kategorien: kategorien as StripeKontext['kategorien'],
    stripeKontoId,
    bankKontoId: ((einst as R | null)?.stripe_bank_konto_id as string | null) ?? null,
    premiumPreise: (process.env.STRIPE_PRICE_PREMIUM_SUPPORT ?? '').split(',').map(s => s.trim()).filter(Boolean),
  }
}

// ── Zuordnung Stripe-Kunde → Firma im CRM ────────────────────────────────────

export type FirmaTreffer = { id: string; name: string; accountManager: string | null }

/**
 * Firma zum Stripe-Kunden: 1) an der Firma gespeicherte Kunden-ID, 2) software:112-Mandant
 * (Metadaten tenant_id am Stripe-Kunden bzw. tenants.stripe_customer_id) → firmen.s112_tenant_id,
 * 3) Kundennummer aus den Metadaten → Produktkunde mit dieser Kundennummer.
 * Ein Treffer über 2) oder 3) speichert die Kunden-ID an der Firma (automatische Zuordnung).
 */
export async function findeFirma(k: StripeKontext, kundeId: string | null, kunde: R | null): Promise<FirmaTreffer | null> {
  if (!kundeId) return null
  const q = () => (k.admin.from('firmen') as Admin).select('id, name, account_manager, stripe_customer_id').eq('tenant_id', k.tenantId)
  const treffer = (f: R): FirmaTreffer => ({ id: f.id, name: f.name, accountManager: f.account_manager ?? null })

  const { data: direkt, error } = await q().eq('stripe_customer_id', kundeId).maybeSingle()
  if (error) throw new Error('Firma zum Stripe-Kunden nicht ladbar: ' + error.message)
  if (direkt) return treffer(direkt as R)

  // Eine Firma kann mehrere Stripe-Kunden haben (z. B. zweite Bestellung mit anderer Anmeldung), an der
  // Firma steht aber nur einer: weitere Kunden erkennt die Suite an einer früher zugeordneten Bewegung
  const { data: fruehere, error: fFehler } = await (k.admin.from('stripe_bewegungen') as Admin)
    .select('firma_id').eq('tenant_id', k.tenantId).eq('stripe_customer_id', kundeId).eq('status', 'gebucht').limit(20)
  if (fFehler) throw new Error('Frühere Zuordnung des Stripe-Kunden nicht ladbar: ' + fFehler.message)
  const fruehereFirma = ((fruehere ?? []) as R[]).map(b => b.firma_id as string | null).find(Boolean)
  if (fruehereFirma) {
    const { data: f, error: e } = await q().eq('id', fruehereFirma).maybeSingle()
    if (e) throw new Error('Firma der früheren Zuordnung nicht ladbar: ' + e.message)
    if (f) return treffer(f as R)
  }

  const merken = async (f: R): Promise<FirmaTreffer> => {
    if (!f.stripe_customer_id) {
      const { error: e } = await (k.admin.from('firmen') as Admin)
        .update({ stripe_customer_id: kundeId }).eq('id', f.id).eq('tenant_id', k.tenantId).is('stripe_customer_id', null)
      if (e && e.code !== '23505') throw new Error('Stripe-Kunde konnte nicht an der Firma gespeichert werden: ' + e.message)
    }
    return treffer(f)
  }

  // software:112-Mandant des Kunden
  let s112Tenant = String(kunde?.metadata?.tenant_id ?? '').trim() || null
  if (!s112Tenant && s112Konfiguriert()) {
    const { data: t, error: tFehler } = await (s112Admin().from('tenants') as Admin).select('id').eq('stripe_customer_id', kundeId).limit(1).maybeSingle()
    if (tFehler) throw new Error('software:112-Mandant zum Stripe-Kunden nicht ladbar: ' + tFehler.message)
    s112Tenant = ((t as R | null)?.id as string | undefined) ?? null
  }
  if (s112Tenant && /^[0-9a-f-]{36}$/i.test(s112Tenant)) {
    const { data: f, error: e } = await q().eq('s112_tenant_id', s112Tenant).maybeSingle()
    if (e) throw new Error('Firma zum software:112-Mandanten nicht ladbar: ' + e.message)
    if (f) return merken(f as R)
  }

  const kundennummer = String(kunde?.metadata?.kundennummer ?? '').trim()
  if (kundennummer) {
    const { data: liste, error: e } = await q().contains('produkte', [{ kundennummer }]).limit(2)
    if (e) throw new Error('Firma zur Kundennummer nicht ladbar: ' + e.message)
    if ((liste ?? []).length === 1) return merken((liste as R[])[0])
  }
  return null
}

// ── Buchen ───────────────────────────────────────────────────────────────────

/** Buchungstag: der Tag der Bewegung – liegt er in einem abgeschlossenen Zeitraum, der heutige Tag (Gegenbuchung im offenen Zeitraum) */
async function buchungstag(k: StripeKontext, tag: string): Promise<{ datum: string; verschoben: string | null }> {
  const { data, error } = await (k.admin.rpc as Admin)('pruefe_ea_zeitraum_offen', { p_tenant_id: k.tenantId, p_datum: tag })
  if (error) throw new Error('Zeitraum konnte nicht geprüft werden: ' + error.message)
  const row = (Array.isArray(data) ? data[0] : data) as R | null
  if (!row || row.offen !== false) return { datum: tag, verschoben: null }
  return { datum: heuteWien(), verschoben: tag }
}

/** Eine geplante Buchung schreiben – gibt die ID zurück, auch wenn es sie (Referenz) schon gibt */
async function schreibeBuchung(k: StripeKontext, p: BuchungsPlan, werte: { datum: string; beschreibung: string; firmaId: string | null; belegnummer: string | null; notizen: string | null }): Promise<{ id: string; neu: boolean }> {
  const { data, error } = await (k.admin.from('ea_transaktionen') as Admin).insert({
    tenant_id: k.tenantId, typ: p.typ, datum: werte.datum,
    beschreibung: (p.zusatz === 'rundung' ? `Rundungsdifferenz – ${werte.beschreibung}` : werte.beschreibung).slice(0, 300),
    kategorie_id: k.kategorien[p.kategorie], firma_id: p.kategorie === 'gebuehr' ? null : werte.firmaId, konto_id: k.stripeKontoId,
    betrag_netto: euro(p.netto), ust_satz: p.satz, abzugsfaehig_pct: 100,
    belegnummer: werte.belegnummer, bank_ref: p.ref, import_quelle: 'stripe', notizen: werte.notizen,
    // Stripe-Gebühren (Stripe Payments Europe Ltd., Irland): Reverse Charge → Kz 057/066 in der UVA
    reverse_charge: p.kategorie === 'gebuehr',
  }).select('id').single()
  if (!error) return { id: (data as R).id as string, neu: true }
  if (error.code !== '23505') throw new Error(`Buchung ${p.ref} nicht gespeichert: ${error.message}`)
  const { data: da, error: ladeFehler } = await (k.admin.from('ea_transaktionen') as Admin)
    .select('id').eq('tenant_id', k.tenantId).eq('bank_ref', p.ref).maybeSingle()
  if (ladeFehler || !da) throw new Error(`Buchung ${p.ref} besteht, ist aber nicht ladbar: ${ladeFehler?.message ?? 'nicht gefunden'}`)
  return { id: (da as R).id as string, neu: false }
}

async function schreibeUmbuchung(k: StripeKontext, ref: string, von: string, nach: string, cent: number, datum: string, beschreibung: string): Promise<void> {
  const { error } = await (k.admin.from('konto_umbuchungen') as Admin).insert({
    tenant_id: k.tenantId, von_konto_id: von, nach_konto_id: nach, betrag: euro(cent), datum, beschreibung, stripe_ref: ref,
  })
  if (error && error.code !== '23505') throw new Error(`Umbuchung ${ref} nicht gespeichert: ${error.message}`)
}

/** Stripe-Rechnung (PDF) als Beleg an die Einnahmen hängen – Fehler hier verhindern die Buchung nicht */
async function haengeBelegAn(k: StripeKontext, rechnung: R, buchungIds: string[]): Promise<string | null> {
  const url = rechnung.invoice_pdf as string | undefined
  if (!url || buchungIds.length === 0) return url ? null : 'Stripe liefert für diese Rechnung kein PDF.'
  try {
    const { data: vorhanden, error: vFehler } = await (k.admin.from('ea_belege') as Admin)
      .select('ea_transaktion_id').eq('tenant_id', k.tenantId).in('ea_transaktion_id', buchungIds)
    if (vFehler) throw new Error(vFehler.message)
    const fehlen = buchungIds.filter(id => !((vorhanden ?? []) as R[]).some(b => b.ea_transaktion_id === id))
    if (fehlen.length === 0) return null
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) throw new Error(`PDF-Abruf ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length === 0 || bytes.subarray(0, 4).toString('latin1') !== '%PDF') throw new Error('Antwort ist kein PDF')
    const nummer = String(rechnung.number ?? rechnung.id).replace(/[^a-zA-Z0-9._-]/g, '_')
    const pfad = `${k.tenantId}/stripe/${rechnung.id}.pdf`
    const { error: upFehler } = await k.admin.storage.from('ea-belege').upload(pfad, bytes, { contentType: 'application/pdf', upsert: true })
    if (upFehler) throw new Error(upFehler.message)
    const { error: insFehler } = await (k.admin.from('ea_belege') as Admin).insert(fehlen.map(id => ({
      tenant_id: k.tenantId, ea_transaktion_id: id, dateiname: `Stripe-Rechnung_${nummer}.pdf`, dateityp: 'application/pdf',
      groesse_bytes: bytes.length, storage_pfad: pfad, status: 'verbucht', verbucht_am: new Date().toISOString(),
    })))
    if (insFehler) throw new Error(insFehler.message)
    return null
  } catch (e) {
    return `Beleg (PDF) konnte nicht angehängt werden: ${e instanceof Error ? e.message : String(e)}`
  }
}

/** Positionen einer Rechnung vollständig laden (die Rechnung selbst trägt nur die ersten 10) */
async function allePositionen(api: StripeApi, rechnung: R): Promise<R[]> {
  const erste = (rechnung.lines?.data ?? []) as R[]
  if (!rechnung.lines?.has_more) return erste
  return api.liste(`/invoices/${rechnung.id}/lines`)
}

type Bezug = { zahlung: R | null; rechnung: R | null; kundeId: string | null; kunde: R | null }

/** Zahlung (Charge), Rechnung und Kunde zu einer Bewegung – je nach Art über Erstattung bzw. Rückbuchung */
async function ladeBezug(api: StripeApi, bt: R): Promise<Bezug> {
  const quelle = idVon(bt.source) ?? ''
  let zahlungId: string | null = null
  if (/^(ch_|py_)/.test(quelle)) zahlungId = quelle
  else if (/^(re_|pyr_)/.test(quelle)) zahlungId = idVon((await api.get(`/refunds/${quelle}`)).charge)
  else if (/^(dp_|du_)/.test(quelle)) zahlungId = idVon((await api.get(`/disputes/${quelle}`)).charge)
  if (!zahlungId) return { zahlung: null, rechnung: null, kundeId: null, kunde: null }
  const zahlung = await api.get(`/charges/${zahlungId}`)
  const rechnungId = idVon(zahlung.invoice)
  const rechnung = rechnungId ? await api.get(`/invoices/${rechnungId}`) : null
  const kundeId = idVon(zahlung.customer) ?? idVon(rechnung?.customer)
  let kunde: R | null = null
  if (kundeId) {
    kunde = await api.get(`/customers/${kundeId}`)
    if (kunde.deleted) kunde = { id: kundeId, metadata: {}, name: rechnung?.customer_name ?? null }
  }
  return { zahlung, rechnung, kundeId, kunde }
}

/** Erlösgruppen der ursprünglichen Zahlung (für Zahlung und Erstattung dieselbe Aufteilung) */
async function gruppenDerZahlung(k: StripeKontext, bezug: Bezug): Promise<{ gruppen: ErloesGruppe[]; ustUnklar: boolean }> {
  const betrag = Number(bezug.zahlung?.amount ?? 0)
  if (!bezug.rechnung) return { gruppen: [{ art: 'saas', satz: 20, brutto: betrag }], ustUnklar: true }
  const zeilen = rechnungsZeilen(await allePositionen(k.api, bezug.rechnung), k.premiumPreise)
  const { gruppen, ustUnklar } = erloesGruppen(zeilen, Number(bezug.rechnung.total ?? 0), Number(bezug.rechnung.tax ?? 0))
  return { gruppen: verteile(gruppen, betrag), ustUnklar }
}

export type BewegungsErgebnis = {
  btId: string
  art: BewegungsArt | 'ohne_stripe'
  status: 'gebucht' | 'nicht_zugeordnet' | 'offen' | 'vorhanden' | 'wartet'
  neu: number
  hinweis?: string
}

/**
 * Eine Stripe-Bewegung buchen. Wiederholbar: Buchungen hängen an eindeutigen Referenzen, die Zeile in
 * stripe_bewegungen entsteht zuletzt – nur wer sie anlegt, erzeugt die Aufgabe.
 */
export async function verarbeiteBewegung(k: StripeKontext, btOderId: R | string): Promise<BewegungsErgebnis> {
  const bt = typeof btOderId === 'string' ? await k.api.get(`/balance_transactions/${btOderId}`) : btOderId
  const btId = bt.id as string
  const art = bewegungsArt(bt)

  const { data: vorhanden, error: vFehler } = await (k.admin.from('stripe_bewegungen') as Admin)
    .select('id, status').eq('tenant_id', k.tenantId).eq('bt_id', btId).maybeSingle()
  if (vFehler) throw new Error('Bewegung nicht ladbar: ' + vFehler.message)
  if (vorhanden) return { btId, art, status: 'vorhanden', neu: 0 }
  if (String(bt.currency ?? 'eur').toLowerCase() !== 'eur') {
    return merke(k, bt, art, { status: 'offen', hinweis: `Währung ${String(bt.currency).toUpperCase()} – bitte von Hand buchen.`, aufgabe: true })
  }

  const betrag = Number(bt.amount ?? 0)
  const gebuehr = Number(bt.fee ?? 0)
  const quelle = idVon(bt.source)
  const tag = tagWien(Number(bt.created))
  const hinweise: string[] = []
  const plan: BuchungsPlan[] = []
  let neu = 0

  // ── Auszahlung / zurückgeholte Auszahlung: Umbuchung Stripe ↔ Bank ─────────
  if (art === 'auszahlung' || art === 'rueckholung') {
    if (!k.bankKontoId) {
      return merke(k, bt, art, { status: 'offen', hinweis: 'Bankkonto für Stripe-Auszahlungen ist nicht hinterlegt – Umbuchung bitte von Hand anlegen.', aufgabe: true })
    }
    const auszahlung = quelle ? await k.api.get(`/payouts/${quelle}`) : null
    // Erst buchen, wenn das Geld unterwegs zur Bank bestätigt ist – der tägliche Abgleich holt es nach
    if (art === 'auszahlung' && auszahlung && !['paid', 'failed', 'canceled'].includes(String(auszahlung.status))) {
      return { btId, art, status: 'wartet', neu: 0, hinweis: `Auszahlung ${auszahlung.status}` }
    }
    const ankunft = art === 'auszahlung' && auszahlung?.arrival_date
      ? new Date(Number(auszahlung.arrival_date) * 1000).toISOString().slice(0, 10)   // arrival_date ist UTC-Mitternacht des Banktags
      : tag
    const { datum, verschoben } = await buchungstag(k, ankunft)
    const text = art === 'auszahlung' ? `Stripe-Auszahlung ${quelle ?? btId}` : `Stripe-Auszahlung fehlgeschlagen – zurück auf Stripe (${quelle ?? btId})`
    const cent = Math.abs(betrag)
    if (cent > 0) {
      const [von, nach] = betrag < 0 ? [k.stripeKontoId, k.bankKontoId] : [k.bankKontoId, k.stripeKontoId]
      await schreibeUmbuchung(k, `stripe:${btId}`, von, nach, cent, datum, verschoben ? `${text} (ursprünglich ${tagText(verschoben)})` : text)
    }
    const g = gebuehrBuchung(btId, gebuehr)
    if (g) await schreibeBuchung(k, g, { datum, beschreibung: `Stripe-Gebühr Auszahlung ${quelle ?? btId}`, firmaId: null, belegnummer: null, notizen: null })
    return merke(k, bt, art, { status: 'gebucht', datum })
  }

  // ── Reine Stripe-Gebühr (z. B. Monatsgebühren): Ausgabe ─────────────────────
  if (art === 'gebuehr') {
    const { datum } = await buchungstag(k, tag)
    const g = gebuehrBuchung(btId, gebuehr - betrag)   // amount ist negativ = Kosten
    if (g) await schreibeBuchung(k, g, { datum, beschreibung: `Stripe-Gebühr: ${String(bt.description ?? bt.type)}`, firmaId: null, belegnummer: null, notizen: NOTIZ_GEBUEHR })
    return merke(k, bt, art, { status: 'gebucht', datum })
  }

  if (art === 'unbekannt') {
    return merke(k, bt, art, { status: 'offen', hinweis: `Unbekannte Stripe-Bewegung „${bt.type}“ (${String(bt.description ?? '–')}) – bitte von Hand buchen.`, aufgabe: true })
  }

  // ── Zahlung bzw. Korrektur (Erstattung, Rückbuchung) ───────────────────────
  const bezug = await ladeBezug(k.api, bt)
  const firma = await findeFirma(k, bezug.kundeId, bezug.kunde)
  const kundeName = firma?.name ?? String(bezug.rechnung?.customer_name ?? bezug.kunde?.name ?? bezug.kunde?.email ?? 'unbekannter Kunde')
  const nummer = (bezug.rechnung?.number as string | null) ?? null
  const { gruppen: basis, ustUnklar } = await gruppenDerZahlung(k, bezug)
  if (ustUnklar) hinweise.push('Steuersatz der Stripe-Rechnung ließ sich keinem Satz der E&A zuordnen – bitte Buchung prüfen.')

  const { datum, verschoben } = await buchungstag(k, tag)
  if (verschoben) hinweise.push(`Zeitraum ${tagText(verschoben)} ist abgeschlossen – am ${tagText(datum)} gebucht.`)

  let beschreibung: string
  let basisRef: string
  if (art === 'zahlung') {
    // Referenz über die Rechnung (deckt sich mit dem früheren Zahlungs-Sync); bei Teilzahlungen je Zahlung
    const ganz = !!bezug.rechnung && Number(bezug.zahlung?.amount ?? 0) === Number(bezug.rechnung.total ?? -1)
    basisRef = `stripe:${ganz ? bezug.rechnung!.id : bezug.zahlung?.id ?? btId}`
    plan.push(...erloesBuchungen(verteile(basis, betrag), basisRef))
    beschreibung = `software:112 ${kundeName}${nummer ? ` – Rechnung ${nummer}` : ''}`
  } else {
    basisRef = `stripe:${btId}`
    plan.push(...erloesBuchungen(verteile(basis, betrag), basisRef))
    const grund = /^(dp_|du_)/.test(quelle ?? '') ? (betrag < 0 ? 'Rückbuchung' : 'Rückbuchung aufgehoben') : betrag < 0 ? 'Erstattung' : 'Erstattung fehlgeschlagen'
    beschreibung = `${grund} software:112 ${kundeName}${nummer ? ` – Rechnung ${nummer}` : ''}`
  }
  const g = gebuehrBuchung(btId, gebuehr)
  if (g) plan.push(g)
  if (kontoWirkung(plan) !== Number(bt.net ?? betrag - gebuehr)) {
    throw new Error(`Bewegung ${btId}: Buchungsplan (${kontoWirkung(plan)} Cent) weicht vom Stripe-Netto (${bt.net} Cent) ab – nichts gebucht.`)
  }

  const notiz = [
    `Stripe ${quelle ?? ''} · Bewegung ${btId}`,
    verschoben ? `Ursprüngliches Datum ${tagText(verschoben)} (Zeitraum abgeschlossen)` : null,
    bezug.rechnung?.hosted_invoice_url ? `Rechnung: ${bezug.rechnung.hosted_invoice_url}` : null,
  ].filter(Boolean).join('\n')
  const einnahmen: string[] = []
  for (const p of plan) {
    const b = await schreibeBuchung(k, p, {
      datum, firmaId: firma?.id ?? null, belegnummer: p.kategorie === 'gebuehr' ? null : nummer,
      beschreibung: p.kategorie === 'gebuehr' ? `Stripe-Gebühr ${kundeName}${nummer ? ` – Rechnung ${nummer}` : ''}` : beschreibung,
      notizen: p.kategorie === 'gebuehr' ? NOTIZ_GEBUEHR : notiz,
    })
    if (b.neu) neu++
    if (p.typ === 'einnahme') einnahmen.push(b.id)
  }
  if (art === 'zahlung' && bezug.rechnung) {
    const belegHinweis = await haengeBelegAn(k, bezug.rechnung, einnahmen)
    if (belegHinweis) hinweise.push(belegHinweis)
    await markiereInSoftware112(bezug.rechnung.id as string)
  }

  const ergebnis = await merke(k, bt, art, {
    status: firma ? 'gebucht' : 'nicht_zugeordnet', datum, firma, kundeId: bezug.kundeId, kundeName,
    invoiceId: (bezug.rechnung?.id as string | null) ?? null, nummer, buchungRef: basisRef,
    hinweis: hinweise.join(' ') || undefined,
    aufgabe: !firma || ustUnklar,
  })
  return { ...ergebnis, neu }
}

const NOTIZ_GEBUEHR = 'Stripe Payments Europe Ltd. (Irland): sonstige Leistung aus der EU – Reverse Charge (in der UVA Kz 057 und Kz 066).'

/** software:112 führt ein Zahlungsprotokoll für die Suite – dort als verbucht kennzeichnen (best effort) */
async function markiereInSoftware112(invoiceId: string): Promise<void> {
  if (!s112Konfiguriert()) return
  try {
    await (s112Admin().from('stripe_zahlungen_log') as Admin)
      .update({ hs_verbucht_am: new Date().toISOString() }).eq('stripe_invoice_id', invoiceId).is('hs_verbucht_am', null)
  } catch (e) { console.error('[Stripe] Zahlungsprotokoll in software:112 nicht markiert:', e) }
}

type Merkzettel = {
  status: 'gebucht' | 'nicht_zugeordnet' | 'offen'
  datum?: string
  firma?: FirmaTreffer | null
  kundeId?: string | null
  kundeName?: string | null
  invoiceId?: string | null
  nummer?: string | null
  buchungRef?: string
  hinweis?: string
  aufgabe?: boolean
}

/** Zeile in stripe_bewegungen anlegen – wer sie anlegt, erzeugt (falls nötig) die Aufgabe */
async function merke(k: StripeKontext, bt: R, art: BewegungsArt, m: Merkzettel): Promise<BewegungsErgebnis> {
  const btId = bt.id as string
  const { data, error } = await (k.admin.from('stripe_bewegungen') as Admin).insert({
    tenant_id: k.tenantId, bt_id: btId, typ: String(bt.type ?? ''), art, status: m.status,
    betrag: euro(Number(bt.amount ?? 0)), gebuehr: euro(Number(bt.fee ?? 0)), datum: m.datum ?? tagWien(Number(bt.created)),
    quelle_id: idVon(bt.source), stripe_customer_id: m.kundeId ?? null, kunde_name: m.kundeName ?? null, firma_id: m.firma?.id ?? null,
    invoice_id: m.invoiceId ?? null, rechnungsnummer: m.nummer ?? null, buchung_ref: m.buchungRef ?? null, hinweis: m.hinweis ?? null,
  }).select('id').single()
  if (error) {
    if (error.code === '23505') return { btId, art, status: 'vorhanden', neu: 0 }
    throw new Error(`Bewegung ${btId} nicht protokolliert: ${error.message}`)
  }
  if (m.aufgabe) {
    try {
      const betrag = euro(Number(bt.amount ?? 0)).toLocaleString('de-AT', { style: 'currency', currency: 'EUR' })
      const offen = m.status === 'offen'
      const titel = offen
        ? `Stripe-Bewegung von Hand buchen: ${betrag}`
        : m.status === 'nicht_zugeordnet'
          ? `Stripe-Zahlung nicht zugeordnet: ${m.kundeName ?? 'unbekannter Kunde'} (${betrag})`
          : `Stripe-Buchung prüfen: ${m.kundeName ?? ''} (${betrag})`
      const beschreibung = [
        m.status === 'nicht_zugeordnet'
          ? `Die Stripe-Zahlung${m.nummer ? ` zur Rechnung ${m.nummer}` : ''} wurde in der E&A gebucht, aber keiner Firma im CRM zugeordnet.\n`
            + `Bitte unter software:112 → Mandanten den Stripe-Kunden ${m.kundeId ?? ''} einer Firma zuordnen – die Buchungen werden dann nachgezogen.`
          : null,
        m.hinweis ?? null,
        `Stripe-Bewegung ${btId} vom ${tagText(tagWien(Number(bt.created)))}.`,
      ].filter(Boolean).join('\n\n')
      const aufgabeId = await aufgabeAnlegen(k.admin, {
        tenantId: k.tenantId, titel, beschreibung, bereich: 'ea', prioritaet: 'hoch',
        firmaId: m.firma?.id ?? null, verantwortlichId: null,
      })
      await (k.admin.from('stripe_bewegungen') as Admin).update({ aufgabe_id: aufgabeId }).eq('id', (data as R).id)
    } catch (e) { console.error('[Stripe] Aufgabe nicht angelegt:', e) }
  }
  return { btId, art, status: m.status, neu: 0, hinweis: m.hinweis }
}

/**
 * Nicht zugeordnete Bewegungen erneut zuordnen (nach dem Verknüpfen einer Firma bzw. im täglichen
 * Abgleich): Firma an den Buchungen und der Bewegung nachtragen, Aufgabe erledigen.
 */
export async function ordneOffeneZu(k: StripeKontext, fest?: { kundeId: string; firma: FirmaTreffer }): Promise<number> {
  const { data, error } = await (k.admin.from('stripe_bewegungen') as Admin)
    .select('id, bt_id, stripe_customer_id, buchung_ref, aufgabe_id')
    .eq('tenant_id', k.tenantId).eq('status', 'nicht_zugeordnet').order('erstellt_am').limit(500)
  if (error) throw new Error('Offene Zuordnungen nicht ladbar: ' + error.message)
  let zugeordnet = 0
  const jeKunde = new Map<string, FirmaTreffer | null>()
  // Von Hand gewählte Firma für einen Kunden (Seite software:112) – gilt vor der automatischen Suche
  if (fest) jeKunde.set(fest.kundeId, fest.firma)
  for (const b of (data ?? []) as R[]) {
    const kundeId = b.stripe_customer_id as string | null
    if (!kundeId) continue
    if (!jeKunde.has(kundeId)) {
      const kunde = await k.api.get(`/customers/${kundeId}`).catch(() => null)
      jeKunde.set(kundeId, await findeFirma(k, kundeId, kunde && !kunde.deleted ? kunde : null))
    }
    const firma = jeKunde.get(kundeId)
    if (!firma) continue
    // Erlösbuchungen der Bewegung: Basisreferenz und ihre Zusätze (weitere Erlösart, Rundung)
    const basis = b.buchung_ref as string | null
    if (basis) {
      for (const filter of [(q: Admin) => q.eq('bank_ref', basis), (q: Admin) => q.like('bank_ref', `${basis}:%`)]) {
        const { error: uFehler } = await filter((k.admin.from('ea_transaktionen') as Admin)
          .update({ firma_id: firma.id }).eq('tenant_id', k.tenantId).eq('import_quelle', 'stripe').eq('typ', 'einnahme').is('firma_id', null))
        if (uFehler) throw new Error('Firma konnte an der Buchung nicht nachgetragen werden: ' + uFehler.message)
      }
    }
    const { error: bFehler } = await (k.admin.from('stripe_bewegungen') as Admin)
      .update({ status: 'gebucht', firma_id: firma.id }).eq('id', b.id)
    if (bFehler) throw new Error('Bewegung konnte nicht aktualisiert werden: ' + bFehler.message)
    if (b.aufgabe_id) {
      await (k.admin.from('aufgaben') as Admin)
        .update({ status: 'erledigt', erledigt_am: new Date().toISOString(), firma_id: firma.id }).eq('id', b.aufgabe_id).neq('status', 'erledigt')
    }
    zugeordnet++
  }
  return zugeordnet
}
