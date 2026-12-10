// Umzug der Suite auf eine eigene Adresse (KAN-446): Aufrufe der früheren Adresse
// (z. B. hohenstein-suite.vercel.app) werden dauerhaft auf die neue weitergeleitet,
// der Pfad bleibt erhalten.
//
// Geschaltet wird über zwei Umgebungsvariablen – ohne sie passiert nichts:
//   SUITE_ALTE_HOSTS     kommagetrennte frühere Hosts, z. B. „hohenstein-suite.vercel.app“
//   NEXT_PUBLIC_APP_URL  die neue Hauptadresse, z. B. „https://suite.hohenstein-partner.at“
//
// /api bleibt bewusst ausgenommen: Das Formular der Website (POST mit CORS), die
// Vercel-Cron-Aufrufe und Webhooks vertragen keine Weiterleitung und sollen unter
// der alten Adresse weiterlaufen, bis sie umgestellt sind.

function hostVon(wert: string | null | undefined): string {
  return (wert ?? '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '')
}

/** Ziel-URL der Weiterleitung oder null, wenn der Aufruf bleiben soll, wo er ist. */
export function alteAdresseZiel(
  host: string | null | undefined,
  pfad: string,
  suche: string,
  env: { alteHosts?: string; appUrl?: string } = {
    alteHosts: process.env.SUITE_ALTE_HOSTS,
    appUrl: process.env.NEXT_PUBLIC_APP_URL,
  },
): string | null {
  const alteHosts = (env.alteHosts ?? '').split(',').map(hostVon).filter(Boolean)
  if (alteHosts.length === 0) return null

  let ziel: URL
  try {
    ziel = new URL((env.appUrl ?? '').trim())
  } catch {
    return null
  }
  if (ziel.protocol !== 'https:') return null

  const aktuell = hostVon(host)
  if (!aktuell || !alteHosts.includes(aktuell)) return null
  // Schleife ausschließen: Die neue Adresse steht versehentlich in der Liste der alten.
  if (aktuell === ziel.host.toLowerCase()) return null
  if (pfad === '/api' || pfad.startsWith('/api/')) return null

  return `${ziel.origin}${pfad}${suche}`
}
