import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { s112DemoUserAktiv, s112Konfiguriert, s112LetzteAnmeldungen, S112_APP_URL } from '@/lib/s112/admin'
import { sendeSystemMail, sendeTrialErinnerungMail, transaktionalKonfiguriert, esc } from '@/lib/email/transaktional'
import { heuteWien, plusTage, tageZwischen, naechsterWerktag, tagText, ZEITZONE } from '@/lib/datum/wien'
import {
  trialAccountManager, TRIAL_ACCOUNT_MANAGER_EMAIL, TRIAL_ACCOUNT_MANAGER_NAME, TRIAL_ERINNERUNG_TAGE, type TrialAccountManager,
} from '@/lib/public/trialNachfassen'

export const dynamic = 'force-dynamic'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

const meldung = (e: unknown) => (e instanceof Error ? e.message : String(e))

// GET /api/cron/demo-zugaenge – täglich (vercel.json, 05:30 UTC = 06:30 bzw. 07:30 Wiener Zeit):
//   1) abgelaufene Demo-Zugänge in software:112 sperren; bei Trialzugängen (Selbstregistrierung über
//      hohenstein-partner.at) bekommt der Account Manager eine Aufgabe zum Nachfassen samt Benachrichtigung
//   2) Trialzugänge, die in den nächsten TRIAL_ERINNERUNG_TAGE Tagen ablaufen: Erinnerungsmail an den Interessenten
// „Heute“ ist der Kalendertag in Wien – nicht UTC (Vercel-Zeitpläne selbst kennen keine Zeitzone).
export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization') ?? ''
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 })
  }
  if (!s112Konfiguriert()) return NextResponse.json({ ok: true, hinweis: 'software:112 nicht konfiguriert' })

  const admin = createSupabaseAdminClient()
  const heute = heuteWien()
  const fehler: string[] = []
  const FELDER = 'id, tenant_id, name, email, firma_id, kontakt_id, s112_user_id, gueltig_bis, trial, firmen:firma_id(id, name, account_manager)'

  // ── 1) Abgelaufene Zugänge sperren ─────────────────────────────────────────
  const { data: abgelaufen, error: ladeFehler } = await (admin.from('demo_zugaenge') as Admin)
    .select(FELDER).eq('status', 'aktiv').not('gueltig_bis', 'is', null).lt('gueltig_bis', heute)
  if (ladeFehler) return NextResponse.json({ ok: false, fehler: ['Zugänge laden: ' + ladeFehler.message] }, { status: 500 })

  let gesperrt = 0
  let aufgaben = 0
  const zeilen = (abgelaufen ?? []) as R[]
  const trialDabei = zeilen.some(z => z.trial)
  const anmeldungen = trialDabei ? await s112LetzteAnmeldungen(zeilen.filter(z => z.trial && z.s112_user_id).map(z => z.s112_user_id)) : new Map<string, string | null>()
  const amJeMandant = new Map<string, TrialAccountManager | null>()

  for (const z of zeilen) {
    try {
      if (z.s112_user_id) await s112DemoUserAktiv(z.s112_user_id, false)
      // Nur wer die Zeile wirklich von „aktiv“ auf „abgelaufen“ stellt, legt die Aufgabe an (kein Doppel bei parallelem Lauf)
      const { data: umgestellt, error } = await (admin.from('demo_zugaenge') as Admin)
        .update({ status: 'abgelaufen' }).eq('id', z.id).eq('status', 'aktiv').select('id')
      if (error) throw new Error(error.message)
      if (!umgestellt || (umgestellt as R[]).length === 0) continue
      gesperrt++
    } catch (e) { fehler.push(`${z.id}: ${meldung(e)}`); continue }

    if (!z.trial) continue
    try {
      if (!amJeMandant.has(z.tenant_id)) amJeMandant.set(z.tenant_id, await trialAccountManager(admin, z.tenant_id))
      await nachfassAufgabe(admin, z, amJeMandant.get(z.tenant_id) ?? null, heute, z.s112_user_id ? anmeldungen.get(z.s112_user_id) ?? null : null)
      aufgaben++
    } catch (e) { fehler.push(`${z.id} (Aufgabe): ${meldung(e)}`) }
  }

  // ── 2) Erinnerung an Interessenten kurz vor Ablauf ─────────────────────────
  let erinnert = 0
  if (transaktionalKonfiguriert() && TRIAL_ERINNERUNG_TAGE > 0) {
    const { data: bald, error } = await (admin.from('demo_zugaenge') as Admin)
      .select('id, name, email, gueltig_bis').eq('status', 'aktiv').eq('trial', true).is('erinnerung_gesendet_am', null)
      .gte('gueltig_bis', heute).lte('gueltig_bis', plusTage(heute, TRIAL_ERINNERUNG_TAGE))
    if (error) fehler.push('Erinnerungen laden: ' + error.message)
    for (const z of (bald ?? []) as R[]) {
      try {
        // Erst als verschickt markieren, dann senden (kein Doppelversand bei parallelem Lauf);
        // scheitert der Versand, wird die Markierung zurückgenommen und der nächste Lauf versucht es erneut
        const { data: markiert, error: markFehler } = await (admin.from('demo_zugaenge') as Admin)
          .update({ erinnerung_gesendet_am: new Date().toISOString() }).eq('id', z.id).is('erinnerung_gesendet_am', null).select('id')
        if (markFehler) throw new Error(markFehler.message)
        if (!markiert || (markiert as R[]).length === 0) continue
        try {
          await sendeTrialErinnerungMail({
            an: z.email, name: z.name, appUrl: S112_APP_URL, gueltigBis: z.gueltig_bis, resttage: tageZwischen(heute, z.gueltig_bis),
            ansprechpartnerName: TRIAL_ACCOUNT_MANAGER_NAME, ansprechpartnerEmail: TRIAL_ACCOUNT_MANAGER_EMAIL,
          })
        } catch (mailFehler) {
          await (admin.from('demo_zugaenge') as Admin).update({ erinnerung_gesendet_am: null }).eq('id', z.id)
          throw mailFehler
        }
        erinnert++
      } catch (e) { fehler.push(`${z.id} (Erinnerung): ${meldung(e)}`) }
    }
  }

  return NextResponse.json({ ok: true, heute, gesperrt, aufgaben, erinnert, fehler })
}

/** Aufgabe „nachfassen“ für den Account Manager anlegen und ihn benachrichtigen (Glocke + E-Mail). */
async function nachfassAufgabe(admin: Admin, z: R, am: TrialAccountManager | null, heute: string, letzteAnmeldung: string | null) {
  const firma = z.firmen as R | null
  const wer = firma?.name ? `${firma.name} (${z.name})` : z.name

  // Kontakt der Trialanfrage (für die Verknüpfung in der Aufgabe)
  let kontaktId: string | null = z.kontakt_id ?? null
  if (!kontaktId) {
    const { data: k } = await (admin.from('kontakte') as Admin).select('id').eq('tenant_id', z.tenant_id).eq('email', z.email).limit(1).maybeSingle()
    kontaktId = (k as R | null)?.id ?? null
  }
  // Firma ohne Account Manager → dem Trial-Account-Manager zuordnen (bestehende Zuordnung bleibt)
  if (firma?.id && !firma.account_manager && am) {
    await (admin.from('firmen') as Admin).update({ account_manager: am.id }).eq('id', firma.id).is('account_manager', null)
  }

  const anmeldung = letzteAnmeldung
    ? new Date(letzteAnmeldung).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: ZEITZONE })
    : 'nie angemeldet'
  const titel = `Testzugang abgelaufen – nachfassen: ${wer}`
  const beschreibung = `Der software:112-Testzugang von ${z.name} (${z.email}) ist am ${tagText(z.gueltig_bis)} abgelaufen und wurde gesperrt.\n`
    + `Letzte Anmeldung: ${anmeldung}\n\n`
    + `Bitte nachfassen: Interesse klären, Vorführtermin anbieten – oder den Zugang verlängern (software:112 → Demo-Umgebung → Vorführ-Zugänge).`
  const faellig = naechsterWerktag(heute)

  const { data: neu, error } = await (admin.from('aufgaben') as Admin).insert({
    tenant_id: z.tenant_id, titel, beschreibung, status: 'offen', prioritaet: 'normal', bereich: 'crm',
    // ohne Account Manager im Team geht die Aufgabe an alle
    verantwortlich_id: am?.id ?? null, fuer_alle: !am,
    faellig_am: faellig, firma_id: firma?.id ?? null, kontakt_id: kontaktId,
  }).select('id').single()
  if (error) throw new Error(error.message)
  const aufgabeId = (neu as R).id as string
  if (!am) return

  // Benachrichtigung – best effort (sendeBenachrichtigung braucht eine Benutzersitzung, die es im Cron nicht gibt)
  const href = `/aufgaben?id=${aufgabeId}`
  const benachrichtigungId = crypto.randomUUID()
  const text = `${beschreibung}\n\nFällig am ${tagText(faellig)}`
  try {
    const { error: bFehler } = await (admin.from('benachrichtigungen') as Admin).insert({
      id: benachrichtigungId, tenant_id: z.tenant_id, empfaenger_id: am.id, ausgeloest_von: null, art: 'aufgabe_zugewiesen',
      titel: `Aufgabe zugewiesen: ${titel}`, text, href, quelle_typ: 'aufgabe', quelle_id: aufgabeId,
    })
    if (bFehler) console.error('demo-zugaenge (Benachrichtigung):', bFehler.message)
    if (am.benachrichtigungEmail && transaktionalKonfiguriert()) {
      const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '')
      const anrede = am.name.split(' ')[0]
      await sendeSystemMail(am.email, `[Suite] Aufgabe zugewiesen: ${titel}`,
        `Hallo ${anrede},\n\n${titel}\n\n${text}\n\nIn der Suite öffnen: ${appUrl}${href}\n\n– Hohenstein Suite`,
        `<p>Hallo ${esc(anrede)},</p><p><strong>${esc(titel)}</strong></p>`
        + `<p style="white-space:pre-wrap;border-left:3px solid #E4E6EB;padding-left:10px;color:#22252B">${esc(text)}</p>`
        + `<p><a href="${esc(appUrl + href)}" style="display:inline-block;background:#4F86D6;color:#fff;padding:8px 14px;border-radius:8px;text-decoration:none">In der Suite öffnen</a></p>`
        + `<p style="color:#6E717A;font-size:12px">Hohenstein Suite · E-Mail-Benachrichtigungen lassen sich im Profil abschalten.</p>`)
      if (!bFehler) await (admin.from('benachrichtigungen') as Admin).update({ email_gesendet_am: new Date().toISOString() }).eq('id', benachrichtigungId)
    }
  } catch (e) { console.error('demo-zugaenge (Benachrichtigung):', e) }
}
