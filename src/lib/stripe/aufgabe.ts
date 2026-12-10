// ── Aufgaben aus Stripe-Ereignissen (server-only, Service-Role) ──────────────
// Legt eine Aufgabe an und benachrichtigt die Empfänger über die Glocke und –
// wenn im Profil nicht abgeschaltet – per E-Mail. Ohne Verantwortlichen geht die
// Aufgabe an alle. Die Benachrichtigung ist best effort (wie im Trial-Cron:
// sendeBenachrichtigung braucht eine Benutzersitzung, die es hier nicht gibt).
import type { SupabaseClient } from '@supabase/supabase-js'
import { heuteWien, naechsterWerktag } from '@/lib/datum/wien'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

export type AufgabeEingabe = {
  tenantId: string
  titel: string
  beschreibung: string
  bereich: 'crm' | 'ea'
  prioritaet?: 'niedrig' | 'normal' | 'hoch'
  firmaId?: string | null
  verantwortlichId?: string | null
}

export async function aufgabeAnlegen(admin: SupabaseClient, a: AufgabeEingabe): Promise<string> {
  const { data, error } = await (admin.from('aufgaben') as Admin).insert({
    tenant_id: a.tenantId, titel: a.titel.slice(0, 200), beschreibung: a.beschreibung, status: 'offen',
    prioritaet: a.prioritaet ?? 'normal', bereich: a.bereich, firma_id: a.firmaId ?? null,
    verantwortlich_id: a.verantwortlichId ?? null, fuer_alle: !a.verantwortlichId, faellig_am: naechsterWerktag(heuteWien()),
  }).select('id').single()
  if (error) throw new Error('Aufgabe nicht angelegt: ' + error.message)
  const aufgabeId = (data as R).id as string

  try {
    const { data: mitglieder, error: mFehler } = await (admin.rpc as Admin)('mandant_mitglieder_mit_email', { p_tenant_id: a.tenantId })
    if (mFehler) throw new Error(mFehler.message)
    const empfaenger = ((mitglieder ?? []) as R[]).filter(m => !a.verantwortlichId || m.user_id === a.verantwortlichId)
    const href = `/aufgaben?id=${aufgabeId}`
    const art = a.verantwortlichId ? 'aufgabe_zugewiesen' : 'aufgabe_alle'
    const kopf = a.verantwortlichId ? 'Aufgabe zugewiesen' : 'Aufgabe für alle'
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '')
    if (empfaenger.length === 0) return aufgabeId
    // erst hier laden: der Mailversand (nodemailer) wird nur gebraucht, wenn es Empfänger gibt
    const { esc, sendeSystemMail, transaktionalKonfiguriert } = await import('@/lib/email/transaktional')
    for (const m of empfaenger) {
      const id = crypto.randomUUID()
      const { error: bFehler } = await (admin.from('benachrichtigungen') as Admin).insert({
        id, tenant_id: a.tenantId, empfaenger_id: m.user_id, ausgeloest_von: null, art,
        titel: `${kopf}: ${a.titel}`, text: a.beschreibung, href, quelle_typ: 'aufgabe', quelle_id: aufgabeId,
      })
      if (bFehler) { console.error('[Stripe] Benachrichtigung:', bFehler.message); continue }
      if (m.benachrichtigung_email === false || !m.email || !transaktionalKonfiguriert()) continue
      const anrede = String(m.name ?? '').split(' ')[0]
      await sendeSystemMail(m.email, `[Suite] ${kopf}: ${a.titel}`,
        `Hallo ${anrede},\n\n${a.titel}\n\n${a.beschreibung}\n\nIn der Suite öffnen: ${appUrl}${href}\n\n– Hohenstein Suite`,
        `<p>Hallo ${esc(anrede)},</p><p><strong>${esc(a.titel)}</strong></p>`
        + `<p style="white-space:pre-wrap;border-left:3px solid #E4E6EB;padding-left:10px;color:#22252B">${esc(a.beschreibung)}</p>`
        + `<p><a href="${esc(appUrl + href)}" style="display:inline-block;background:#4F86D6;color:#fff;padding:8px 14px;border-radius:8px;text-decoration:none">In der Suite öffnen</a></p>`
        + `<p style="color:#6E717A;font-size:12px">Hohenstein Suite · E-Mail-Benachrichtigungen lassen sich im Profil abschalten.</p>`)
      await (admin.from('benachrichtigungen') as Admin).update({ email_gesendet_am: new Date().toISOString() }).eq('id', id)
    }
  } catch (e) { console.error('[Stripe] Benachrichtigung zur Aufgabe:', e) }
  return aufgabeId
}
