// ── Stripe-API für die Suite (server-only, nur lesend) ───────────────────────
// Schlanker REST-Client statt SDK: die Suite liest nur (Rechnungen, Zahlungen,
// Bewegungen, Auszahlungen) – das Abo steuert weiterhin software:112.
// Feste API-Version, damit sich die Feldnamen (invoice.charge, lines[].price,
// tax_amounts) nicht mit der Kontoeinstellung ändern. Webhook-Ereignisse werden
// deshalb nie aus ihrem Inhalt verarbeitet, sondern das Objekt wird frisch geladen.
import { createHmac, timingSafeEqual } from 'node:crypto'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>

export const STRIPE_API_VERSION = '2025-02-24.acacia'
const BASIS = 'https://api.stripe.com/v1'

export class StripeFehler extends Error {
  status: number
  constructor(status: number, meldung: string) { super(meldung); this.status = status }
}

export type StripeApi = {
  /** true = Live-Schlüssel, false = Testmodus/Sandbox */
  live: boolean
  get: (pfad: string, params?: R) => Promise<R>
  /** Alle Seiten einer Liste (höchstens `max` Einträge) */
  liste: (pfad: string, params?: R, max?: number) => Promise<R[]>
}

function query(params: R | undefined): string {
  const teile: string[] = []
  const add = (k: string, v: unknown) => {
    if (v == null) return
    if (Array.isArray(v)) v.forEach(x => add(`${k}[]`, x))
    else if (typeof v === 'object') for (const [kk, vv] of Object.entries(v as R)) add(`${k}[${kk}]`, vv)
    else teile.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
  }
  for (const [k, v] of Object.entries(params ?? {})) add(k, v)
  return teile.length ? `?${teile.join('&')}` : ''
}

export function stripeKonfiguriert(): boolean {
  return !!(process.env.STRIPE_SECRET_KEY ?? '').trim()
}

export function stripeApi(schluessel: string = (process.env.STRIPE_SECRET_KEY ?? '').trim(), holen: typeof fetch = fetch): StripeApi {
  if (!schluessel) throw new StripeFehler(500, 'Stripe ist nicht konfiguriert (STRIPE_SECRET_KEY fehlt).')
  const get = async (pfad: string, params?: R): Promise<R> => {
    let letzter: unknown = null
    for (let versuch = 0; versuch < 3; versuch++) {
      try {
        const res = await holen(`${BASIS}${pfad}${query(params)}`, {
          headers: { Authorization: `Bearer ${schluessel}`, 'Stripe-Version': STRIPE_API_VERSION },
          cache: 'no-store',
        })
        const json = (await res.json().catch(() => ({}))) as R
        if (res.ok) return json
        const meldung = `Stripe ${pfad}: ${json?.error?.message ?? res.status}`
        // 429/5xx: kurz warten und wiederholen; alles andere ist endgültig
        if (res.status !== 429 && res.status < 500) throw new StripeFehler(res.status, meldung)
        letzter = new StripeFehler(res.status, meldung)
      } catch (e) {
        if (e instanceof StripeFehler && e.status !== 429 && e.status < 500) throw e
        letzter = e
      }
      await new Promise(r => setTimeout(r, 400 * (versuch + 1)))
    }
    throw letzter instanceof Error ? letzter : new StripeFehler(502, `Stripe ${pfad} nicht erreichbar`)
  }
  const liste = async (pfad: string, params?: R, max = 2000): Promise<R[]> => {
    const out: R[] = []
    let nach: string | undefined
    for (;;) {
      const seite = await get(pfad, { limit: 100, ...params, ...(nach ? { starting_after: nach } : {}) })
      const daten = (seite.data ?? []) as R[]
      out.push(...daten)
      if (!seite.has_more || daten.length === 0 || out.length >= max) break
      nach = daten[daten.length - 1].id as string
    }
    return out
  }
  return { live: !/_test_/.test(schluessel), get, liste }
}

/**
 * Signatur eines Webhook-Aufrufs prüfen (Kopfzeile stripe-signature: t=…,v1=…).
 * HMAC-SHA256 über „<t>.<Rohtext>“ mit dem Endpunkt-Secret; höchstens `toleranzSek` alt.
 */
export function pruefeSignatur(rohtext: string, kopf: string, secret: string, toleranzSek = 300, jetztSek = Math.floor(Date.now() / 1000)): boolean {
  if (!secret || !kopf) return false
  let t = ''
  const v1: string[] = []
  for (const teil of kopf.split(',')) {
    const [k, v] = teil.trim().split('=')
    if (k === 't') t = v ?? ''
    if (k === 'v1' && v) v1.push(v)
  }
  if (!/^\d+$/.test(t) || v1.length === 0) return false
  if (Math.abs(jetztSek - Number(t)) > toleranzSek) return false
  const soll = Buffer.from(createHmac('sha256', secret).update(`${t}.${rohtext}`, 'utf8').digest('hex'), 'utf8')
  return v1.some(sig => {
    const ist = Buffer.from(sig, 'utf8')
    return ist.length === soll.length && timingSafeEqual(ist, soll)
  })
}

export const idVon = (x: unknown): string | null => (typeof x === 'string' ? x : ((x as R | null)?.id as string | undefined) ?? null)
