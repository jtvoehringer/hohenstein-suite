import { NextRequest, NextResponse } from 'next/server'
import { ladeVerbindung, nichtVerbunden, fehlerAntwort } from '@/lib/email/verbindung'
import { mitImap, setzeGelesen, uidsAus } from '@/lib/email/imap'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/nachrichten/flag { folder, uid | uids[], seen: true|false }
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { folder?: string; uid?: number; uids?: number[]; seen?: boolean }
  const folder = body.folder || 'INBOX'
  const uids = uidsAus(body)
  if (!uids.length) return NextResponse.json({ fehler: 'Keine Nachrichten-ID angegeben.' }, { status: 400 })

  const r = await ladeVerbindung()
  if (!r.ok) return nichtVerbunden(r)
  if (!r.v.imap) return NextResponse.json({ fehler: 'IMAP-Zugang unvollständig.', keinKonto: true }, { status: 400 })
  try {
    await mitImap(r.v.imap, c => setzeGelesen(c, folder, uids, body.seen !== false))
    return NextResponse.json({ ok: true, seen: body.seen !== false })
  } catch (e) {
    return fehlerAntwort(e, 502)
  }
}
