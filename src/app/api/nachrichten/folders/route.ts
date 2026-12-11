import { NextRequest, NextResponse } from 'next/server'
import { ladeVerbindung, nichtVerbunden, fehlerAntwort, fehlerText, merkeStatus } from '@/lib/email/verbindung'
import { mitImap, listeOrdner, ordnerAnlegen, ordnerUmbenennen, ordnerLoeschen } from '@/lib/email/imap'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/nachrichten/folders[?konto=privat|gemeinsam] – alle IMAP-Ordner mit Zählern.
// Ohne konto-Parameter die aktive Mailbox (Cookie); mit Parameter gezielt die
// andere Mailbox, z. B. für den Ungelesen-Hinweis am Umschalter.
export async function GET(req: NextRequest) {
  const kontoParam = req.nextUrl.searchParams.get('konto')
  const konto = kontoParam === 'gemeinsam' ? 'gemeinsam' : kontoParam === 'privat' ? 'privat' : undefined
  const r = await ladeVerbindung(konto)
  if (!r.ok) return nichtVerbunden(r)
  if (!r.v.imap) return NextResponse.json({ fehler: 'IMAP-Zugang unvollständig – bitte im E-Mail-Konto ergänzen.', keinKonto: true }, { status: 400 })
  try {
    const folders = await mitImap(r.v.imap, listeOrdner)
    await merkeStatus(r.supabase, r.v.id, null, true)
    return NextResponse.json({ folders, email: r.v.emailAddress })
  } catch (e) {
    await merkeStatus(r.supabase, r.v.id, 'IMAP: ' + fehlerText(e))
    return fehlerAntwort(e, 502)
  }
}

// ── Ordner verwalten (aktive Mailbox) ────────────────────────────────────────
// POST   { name, eltern? }  – neuen Ordner anlegen (eltern = IMAP-Pfad oder leer)
// PATCH  { path, name }     – eigenen Ordner umbenennen
// DELETE { path }           – eigenen Ordner löschen (Nachrichten → Papierkorb)
// Leser dürfen keine Ordner verwalten.

async function verbindungZumVerwalten() {
  const r = await ladeVerbindung()
  if (!r.ok) return { antwort: nichtVerbunden(r) } as const
  if (r.v.role === 'leser') return { antwort: NextResponse.json({ fehler: 'Mit Leserechten können keine Ordner verwaltet werden.' }, { status: 403 }) } as const
  if (!r.v.imap) return { antwort: NextResponse.json({ fehler: 'IMAP-Zugang unvollständig.', keinKonto: true }, { status: 400 }) } as const
  return { imap: r.v.imap } as const
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { name?: string; eltern?: string | null }
  const name = String(body.name ?? '').trim()
  if (!name) return NextResponse.json({ fehler: 'Bitte einen Ordnernamen eingeben.' }, { status: 400 })
  const v = await verbindungZumVerwalten()
  if ('antwort' in v) return v.antwort
  try {
    const path = await mitImap(v.imap, c => ordnerAnlegen(c, name, body.eltern ? String(body.eltern) : null))
    return NextResponse.json({ ok: true, path })
  } catch (e) { return fehlerAntwort(e, 400) }
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { path?: string; name?: string }
  const path = String(body.path ?? '')
  const name = String(body.name ?? '').trim()
  if (!path) return NextResponse.json({ fehler: 'Kein Ordner angegeben.' }, { status: 400 })
  if (!name) return NextResponse.json({ fehler: 'Bitte einen Ordnernamen eingeben.' }, { status: 400 })
  const v = await verbindungZumVerwalten()
  if ('antwort' in v) return v.antwort
  try {
    const neu = await mitImap(v.imap, c => ordnerUmbenennen(c, path, name))
    return NextResponse.json({ ok: true, path: neu })
  } catch (e) { return fehlerAntwort(e, 400) }
}

export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { path?: string }
  const path = String(body.path ?? '')
  if (!path) return NextResponse.json({ fehler: 'Kein Ordner angegeben.' }, { status: 400 })
  const v = await verbindungZumVerwalten()
  if ('antwort' in v) return v.antwort
  try {
    const r = await mitImap(v.imap, c => ordnerLoeschen(c, path))
    return NextResponse.json({ ok: true, ...r })
  } catch (e) { return fehlerAntwort(e, 400) }
}
