// ── Kalendertage in Wiener Zeit (Europe/Vienna = Berlin = Amsterdam) ──────────
// Isomorph (Server und Browser). Vercel läuft in UTC: `new Date().toISOString()`
// liefert zwischen 0 und 1 bzw. 2 Uhr Wiener Zeit noch den Vortag.

export const ZEITZONE = 'Europe/Vienna'

/** Kalendertag eines Zeitpunkts in Wien als JJJJ-MM-TT (Standard: jetzt) */
export function heuteWien(zeitpunkt: Date = new Date()): string {
  const teile = new Intl.DateTimeFormat('en-CA', { timeZone: ZEITZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(zeitpunkt)
  const t = (typ: string) => teile.find(p => p.type === typ)?.value ?? ''
  return `${t('year')}-${t('month')}-${t('day')}`
}

/** Reines Datum (JJJJ-MM-TT) um Tage verschieben – gerechnet über UTC-Mitternacht, ohne Zeitzonen-Effekte */
export function plusTage(tag: string, tage: number): string {
  const d = new Date(`${tag}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + tage)
  return d.toISOString().slice(0, 10)
}

/** Abstand in ganzen Tagen zwischen zwei reinen Daten (bis − von) */
export function tageZwischen(von: string, bis: string): number {
  return Math.round((new Date(`${bis}T00:00:00Z`).getTime() - new Date(`${von}T00:00:00Z`).getTime()) / 86400000)
}

/** Nächster Werktag (Mo–Fr) ab dem Tag selbst – Samstag/Sonntag → Montag */
export function naechsterWerktag(tag: string): string {
  const wochentag = new Date(`${tag}T00:00:00Z`).getUTCDay()   // 0 = Sonntag, 6 = Samstag
  return wochentag === 6 ? plusTage(tag, 2) : wochentag === 0 ? plusTage(tag, 1) : tag
}

/** JJJJ-MM-TT → TT.MM.JJJJ (rein stringbasiert) */
export function tagText(tag: string): string {
  const [j, m, t] = tag.split('-')
  return `${t}.${m}.${j}`
}
