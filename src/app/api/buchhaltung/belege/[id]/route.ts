import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentMembership } from '@/lib/auth/roles'

export const dynamic = 'force-dynamic'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>

// GET /api/buchhaltung/belege/[id] – E&A-Beleg öffnen (Redirect auf signierte URL, 60 s);
// ?download=1 lädt mit Originaldateinamen herunter.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const membership = await getCurrentMembership()
  if (!membership?.tenantId) return NextResponse.json({ error: 'Nicht angemeldet' }, { status: 401 })
  const supabase = await createSupabaseServerClient()
  const { data } = await (supabase.from('ea_belege') as any)
    .select('storage_pfad, dateiname').eq('id', id).eq('tenant_id', membership.tenantId).maybeSingle()
  if (!data) return NextResponse.json({ error: 'Beleg nicht gefunden' }, { status: 404 })
  const download = req.nextUrl.searchParams.get('download') === '1'
  const { data: signed, error } = await supabase.storage.from('ea-belege')
    .createSignedUrl((data as R).storage_pfad, 60, download ? { download: (data as R).dateiname } : undefined)
  if (error || !signed?.signedUrl) return NextResponse.json({ error: 'Link konnte nicht erstellt werden' }, { status: 500 })
  return NextResponse.redirect(signed.signedUrl)
}
