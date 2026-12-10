// Attrappen für die Stripe-Tests: Supabase (Tabellen im Speicher, mit den eindeutigen Schlüsseln der
// echten Datenbank) und die Stripe-API (Objekte je Pfad).
const EINDEUTIG = {
  ea_transaktionen: [['tenant_id', 'bank_ref']],
  konto_umbuchungen: [['tenant_id', 'stripe_ref']],
  stripe_bewegungen: [['tenant_id', 'bt_id']],
  stripe_ereignisse: [['event_id']],
  firmen: [['tenant_id', 'stripe_customer_id']],
}

export function supabaseAttrappe(start = {}, { zeitraumOffen = () => true } = {}) {
  const tabellen = { ea_transaktionen: [], konto_umbuchungen: [], stripe_bewegungen: [], stripe_ereignisse: [], ea_belege: [], aufgaben: [], aktivitaeten: [], benachrichtigungen: [], firmen: [], ea_kategorien: [], tenant_einstellungen: [], ...start }
  const dateien = []
  let zaehler = 0
  const from = name => {
    const zeilen = (tabellen[name] ??= [])
    const z = { op: 'select', filter: [], werte: null, zurueck: false, kopf: false, limit: null }
    const passt = r => z.filter.every(f => f(r))
    const ausfuehren = () => {
      if (z.op === 'insert') {
        const neu = (Array.isArray(z.werte) ? z.werte : [z.werte]).map(w => ({ id: w.id ?? `id_${++zaehler}`, erstellt_am: new Date().toISOString(), ...w }))
        for (const n of neu) for (const schluessel of EINDEUTIG[name] ?? []) {
          if (schluessel.some(s => n[s] == null)) continue
          if (zeilen.some(r => schluessel.every(s => r[s] === n[s]))) return { data: null, error: { code: '23505', message: `doppelt: ${schluessel.join(',')}` } }
        }
        zeilen.push(...neu)
        return { data: neu, error: null }
      }
      const treffer = zeilen.filter(passt)
      if (z.op === 'update') { treffer.forEach(r => Object.assign(r, z.werte)); return { data: treffer, error: null } }
      const data = z.limit ? treffer.slice(0, z.limit) : treffer
      return z.kopf ? { data: null, count: treffer.length, error: null } : { data, error: null }
    }
    const q = {
      select(_spalten, opt) { if (z.op === 'select') z.kopf = !!opt?.head; else z.zurueck = true; return q },
      insert(w) { z.op = 'insert'; z.werte = w; return q },
      update(w) { z.op = 'update'; z.werte = w; return q },
      eq(s, v) { z.filter.push(r => r[s] === v); return q },
      neq(s, v) { z.filter.push(r => r[s] !== v); return q },
      in(s, v) { z.filter.push(r => v.includes(r[s])); return q },
      is(s, v) { z.filter.push(r => (r[s] ?? null) === v); return q },
      gte(s, v) { z.filter.push(r => r[s] >= v); return q },
      like(s, m) { const anfang = m.replace(/%$/, ''); z.filter.push(r => String(r[s] ?? '').startsWith(anfang)); return q },
      contains(s, v) { z.filter.push(r => (r[s] ?? []).some(e => v.every(w => Object.entries(w).every(([k, x]) => e[k] === x)))); return q },
      order() { return q },
      limit(n) { z.limit = n; return q },
      async maybeSingle() { const e = ausfuehren(); return e.error ? e : { data: e.data?.[0] ?? null, error: null } },
      async single() { const e = ausfuehren(); return e.error ? e : e.data?.[0] ? { data: e.data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'keine Zeile' } } },
      then(ok, nein) { return Promise.resolve(ausfuehren()).then(ok, nein) },
    }
    return q
  }
  const admin = {
    from,
    rpc: async (name, p) => {
      if (name === 'pruefe_ea_zeitraum_offen') return { data: [{ offen: zeitraumOffen(p.p_datum), grund: null }], error: null }
      if (name === 'mandant_mitglieder_mit_email') return { data: [], error: null }
      return { data: null, error: { message: `unbekannte RPC ${name}` } }
    },
    storage: { from: () => ({ upload: async (pfad, bytes) => { dateien.push({ pfad, bytes: bytes.length }); return { error: null } } }) },
  }
  return { admin, tabellen, dateien }
}

/** Stripe-Attrappe: objekte = { '/invoices/in_1': {...}, … }, listen = { '/refunds': [...] } */
export function stripeAttrappe(objekte, listen = {}, live = false) {
  const aufrufe = []
  return {
    live, aufrufe,
    get: async pfad => { aufrufe.push(pfad); if (!objekte[pfad]) throw new Error(`Stripe-Attrappe: ${pfad} fehlt`); return objekte[pfad] },
    liste: async (pfad, params) => { aufrufe.push(pfad); const l = listen[pfad]; return typeof l === 'function' ? l(params) : l ?? [] },
  }
}

export const TENANT = '11111111-1111-4111-8111-111111111111'

/** Grundausstattung wie nach der Migration: Kategorien, Konten, eine verknüpfte Firma */
export function grunddaten() {
  return {
    ea_kategorien: [
      { id: 'kat_saas', tenant_id: TENANT, name: 'SaaS Erlöse software:112' },
      { id: 'kat_premium', tenant_id: TENANT, name: 'Erlöse aus Premium-Support software:112' },
      { id: 'kat_gebuehr', tenant_id: TENANT, name: 'Zahlungsgebühren' },
    ],
    tenant_einstellungen: [{ tenant_id: TENANT, stripe_konto_id: 'konto_stripe', stripe_bank_konto_id: 'konto_bank' }],
    firmen: [{ id: 'firma_1', tenant_id: TENANT, name: 'Weingut Muster', s112_tenant_id: '097f67ed-381e-4bb3-952e-758aa9d3a501', account_manager: 'user_paul', stripe_customer_id: null, produkte: [{ produkt: 'software112', kundennummer: 'S112-AT-20001' }] }],
  }
}

/** Saldo eines Kontos in Cent aus den Buchungen der Attrappe (wie ladeKontenMitSaldo, USt wie die Datenbank) */
export function kontoSaldo(tabellen, kontoId) {
  const cent = x => Math.round(x * 100)
  const ust = (netto, satz) => { const u = Math.floor((Math.abs(netto) * satz + 50) / 100); return netto < 0 ? -u : u }
  let saldo = 0
  for (const t of tabellen.ea_transaktionen) {
    if (t.konto_id !== kontoId) continue
    const netto = cent(t.betrag_netto)
    saldo += (t.typ === 'einnahme' ? 1 : -1) * (netto + ust(netto, t.ust_satz))
  }
  for (const u of tabellen.konto_umbuchungen) {
    if (u.von_konto_id === kontoId) saldo -= cent(u.betrag)
    if (u.nach_konto_id === kontoId) saldo += cent(u.betrag)
  }
  return saldo
}
