// Karte „Buchhaltung“ auf der Firmen-Detailseite – Server-Komponente, per Suspense gestreamt.
// Führt alles mit, was in E&A und Fakturierung dieser Firma zugeordnet ist (firma_id):
// E&A-Buchungen, Ausgangsrechnungen/Gutschriften und Eingangsrechnungen – wie der
// Kunden-/Lieferanten-Stammsatz der E&A Suite. Reine Anzeige, Bearbeiten in den Fachseiten.
import Link from 'next/link'
import { Landmark, Lock } from 'lucide-react'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { alleZeilen } from '@/lib/supabase/alleZeilen'
import { getCurrentMembership } from '@/lib/auth/roles'
import { fmtDatum, fmtEuroMitZeichen } from '@/lib/format'
import { heuteWien } from '@/lib/datum/wien'
import { betragKlasse, IMPORT_QUELLEN } from '@/lib/ea/types'
import { ER_STATUS_LABEL, erStatusKlasse } from '@/lib/rechnungen/verbindlichkeiten'
import StatusPill from '@/components/rechnungen/StatusPill'
import {
  firmaKennzahlen, offenerBetrag, rechnungOffen, ueberfaellig,
  type FirmaBuchung, type FirmaEingangsrechnung, type FirmaRechnung,
} from '@/lib/crm/firmaBuchhaltung'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>

/** So viele Zeilen je Abschnitt sofort, der Rest aufklappbar */
const SOFORT = 8

function Rahmen({ children, rechts }: { children: React.ReactNode; rechts?: React.ReactNode }) {
  return (
    <div className="bg-white rounded-xl border border-hs-line p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-sm inline-flex items-center gap-1.5">
          <Landmark size={15} strokeWidth={1.75} className="text-hs-tertiary" /> Buchhaltung
        </h2>
        {rechts}
      </div>
      {children}
    </div>
  )
}

function Abschnitt({ titel, anzahl, zusatz, children }: { titel: string; anzahl: number; zusatz?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5 pt-2 border-t border-hs-line first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <h3 className="text-[13px] font-semibold text-hs-text">{titel} <span className="font-normal text-hs-text-2">({anzahl})</span></h3>
        {zusatz}
      </div>
      {children}
    </section>
  )
}

/** Tabelle mit den ersten SOFORT Zeilen, der Rest hinter „Alle anzeigen“ */
function Liste<T>({ zeilen, zeile }: { zeilen: T[]; zeile: (z: T) => React.ReactNode }) {
  const kopf = zeilen.slice(0, SOFORT)
  const rest = zeilen.slice(SOFORT)
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px]"><tbody>{kopf.map(zeile)}</tbody></table>
      {rest.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer list-none text-xs font-medium text-hs-blue-700 hover:underline pt-1.5">
            <span className="group-open:hidden">Alle {zeilen.length} anzeigen</span>
            <span className="hidden group-open:inline">Weniger anzeigen</span>
          </summary>
          <table className="w-full text-[12.5px]"><tbody>{rest.map(zeile)}</tbody></table>
        </details>
      )}
    </div>
  )
}

function Kennzahl({ label, wert, klasse = 'text-hs-text' }: { label: string; wert: string; klasse?: string }) {
  return (
    <div className="rounded-lg border border-hs-line bg-hs-bg px-3 py-2 min-w-0">
      <p className="text-[11px] text-hs-text-2 truncate">{label}</p>
      <p className={`text-sm font-semibold betrag whitespace-nowrap ${klasse}`}>{wert}</p>
    </div>
  )
}

export default async function BuchhaltungKarte({ firmaId, zeigeLeer }: { firmaId: string; zeigeLeer: boolean }) {
  const membership = await getCurrentMembership()
  if (!membership) return null
  const tenantId = membership.tenantId
  const supabase = await createSupabaseServerClient()

  const [buchungenRaw, rechnungenRes, eingangRes] = await Promise.all([
    alleZeilen<R>(() => (supabase.from('ea_transaktionen') as R)
      .select('id, typ, datum, beschreibung, belegnummer, import_quelle, betrag_netto, betrag_brutto, erfolgsneutral, is_locked, ea_kategorien(name)')
      .eq('tenant_id', tenantId).eq('firma_id', firmaId)
      .order('datum', { ascending: false }).order('erstellt_am', { ascending: false }).order('id')),
    (supabase.from('belege') as R)
      .select('id, belegart, nummer, status, datum, faellig_am, summe_brutto, bezahlt_betrag')
      .eq('tenant_id', tenantId).eq('firma_id', firmaId).in('belegart', ['rechnung', 'gutschrift'])
      .order('datum', { ascending: false }).order('erstellt_am', { ascending: false }).limit(500),
    (supabase.from('eingangsrechnungen') as R)
      .select('id, rechnungsnummer, beschreibung, status, datum, faellig_am, betrag_brutto')
      .eq('tenant_id', tenantId).eq('firma_id', firmaId)
      .order('datum', { ascending: false }).order('erstellt_am', { ascending: false }).limit(500),
  ])

  const buchungen: FirmaBuchung[] = buchungenRaw.map(b => ({
    id: b.id, typ: b.typ === 'einnahme' ? 'einnahme' : 'ausgabe', datum: b.datum,
    beschreibung: b.beschreibung ?? '', kategorie: (b.ea_kategorien as R | null)?.name ?? null,
    belegnummer: b.belegnummer ?? null, import_quelle: b.import_quelle ?? null,
    betrag_netto: Number(b.betrag_netto ?? 0), betrag_brutto: Number(b.betrag_brutto ?? 0),
    erfolgsneutral: !!b.erfolgsneutral, is_locked: !!b.is_locked,
  }))
  const rechnungen: FirmaRechnung[] = ((rechnungenRes.data ?? []) as R[]).map(r => ({
    id: r.id, belegart: r.belegart, nummer: r.nummer ?? null, status: r.status, datum: r.datum,
    faellig_am: r.faellig_am ?? null, summe_brutto: Number(r.summe_brutto ?? 0), bezahlt_betrag: Number(r.bezahlt_betrag ?? 0),
  }))
  const eingang: FirmaEingangsrechnung[] = ((eingangRes.data ?? []) as R[]).map(e => ({
    id: e.id, rechnungsnummer: e.rechnungsnummer ?? null, beschreibung: e.beschreibung ?? '', status: e.status,
    datum: e.datum, faellig_am: e.faellig_am, betrag_brutto: Number(e.betrag_brutto ?? 0),
  }))
  const fehler = rechnungenRes.error || eingangRes.error

  if (buchungen.length + rechnungen.length + eingang.length === 0) {
    if (!zeigeLeer) return null
    return (
      <Rahmen>
        <p className="text-sm text-hs-text-2">
          {fehler ? 'Buchhaltungsdaten konnten nicht geladen werden.' : 'Noch keine Buchungen oder Rechnungen zu dieser Firma. Ordne in E&A-Buchungen und Eingangsrechnungen die Firma zu, dann erscheinen sie hier.'}
        </p>
      </Rahmen>
    )
  }

  const heute = heuteWien()
  const k = firmaKennzahlen(buchungen, rechnungen, eingang, heute)
  const jahr = heute.slice(0, 4)

  return (
    <Rahmen rechts={
      <span className="text-xs text-hs-text-2">
        {k.gesamt.anzahl} {k.gesamt.anzahl === 1 ? 'Buchung' : 'Buchungen'}, Beträge brutto
      </span>
    }>
      {fehler && <p className="text-[12px] text-hs-err-fg">Ein Teil der Rechnungsdaten konnte nicht geladen werden.</p>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Kennzahl label={`Einnahmen ${jahr}`} wert={fmtEuroMitZeichen(k.jahr.einnahmen)} klasse={k.jahr.einnahmen ? 'text-hs-ok-fg' : 'text-hs-text'} />
        <Kennzahl label={`Ausgaben ${jahr}`} wert={fmtEuroMitZeichen(k.jahr.ausgaben)} />
        <Kennzahl label="Offene Forderungen" wert={fmtEuroMitZeichen(k.forderungen)} klasse={k.forderungen ? 'text-hs-warn-fg' : 'text-hs-text'} />
        <Kennzahl label="Offene Verbindlichkeiten" wert={fmtEuroMitZeichen(k.verbindlichkeiten)} klasse={k.verbindlichkeiten ? 'text-hs-warn-fg' : 'text-hs-text'} />
      </div>
      <p className="text-[11.5px] text-hs-tertiary">
        Gesamt seit Beginn: Einnahmen {fmtEuroMitZeichen(k.gesamt.einnahmen)} · Ausgaben {fmtEuroMitZeichen(k.gesamt.ausgaben)}
      </p>

      {buchungen.length > 0 && (
        <Abschnitt titel="E&A-Buchungen" anzahl={buchungen.length}>
          <Liste zeilen={buchungen} zeile={b => (
            <tr key={b.id} className="border-t border-hs-line first:border-t-0">
              <td className="py-1.5 pr-2 whitespace-nowrap text-hs-text-2 align-top">{fmtDatum(b.datum)}</td>
              <td className="py-1.5 pr-2 align-top min-w-0">
                <Link href={`/buchhaltung/${b.id}`} className="text-hs-text hover:text-hs-blue-700 hover:underline">
                  {b.beschreibung || '(ohne Beschreibung)'}
                </Link>
                <span className="block text-[11px] text-hs-tertiary">
                  {[b.kategorie, b.belegnummer, b.import_quelle && b.import_quelle !== 'manuell' ? IMPORT_QUELLEN[b.import_quelle] ?? b.import_quelle : null, b.erfolgsneutral ? 'erfolgsneutral' : null]
                    .filter(Boolean).join(' · ')}
                </span>
              </td>
              <td className="py-1.5 pr-1 align-top text-right">{b.is_locked && <Lock size={12} className="inline text-hs-tertiary" aria-label="gesperrt" />}</td>
              <td className={`py-1.5 text-right whitespace-nowrap betrag align-top ${betragKlasse(b.typ)}`}>
                {b.typ === 'ausgabe' ? '− ' : ''}{fmtEuroMitZeichen(b.betrag_brutto)}
              </td>
            </tr>
          )} />
        </Abschnitt>
      )}

      {rechnungen.length > 0 && (
        <Abschnitt titel="Ausgangsrechnungen" anzahl={rechnungen.length}
          zusatz={<Link href="/rechnungen/offene-posten" className="text-xs text-hs-blue-700 hover:underline">Offene Posten →</Link>}>
          <Liste zeilen={rechnungen} zeile={r => {
            const offen = rechnungOffen(r)
            return (
              <tr key={r.id} className="border-t border-hs-line first:border-t-0">
                <td className="py-1.5 pr-2 whitespace-nowrap text-hs-text-2">{fmtDatum(r.datum)}</td>
                <td className="py-1.5 pr-2">
                  <Link href={`/rechnungen/${r.id}`} className="text-hs-blue-700 hover:underline font-mono">
                    {r.nummer ?? 'Entwurf'}
                  </Link>
                  {r.belegart === 'gutschrift' && <span className="text-[11px] text-hs-tertiary"> · Gutschrift</span>}
                  {offen && offenerBetrag(r) < r.summe_brutto && (
                    <span className="block text-[11px] text-hs-warn-fg">{fmtEuroMitZeichen(offenerBetrag(r))} offen</span>
                  )}
                </td>
                <td className="py-1.5 pr-2 text-right"><StatusPill status={r.status} ueberfaellig={ueberfaellig(r.faellig_am, heute, offen)} /></td>
                <td className="py-1.5 text-right whitespace-nowrap betrag">
                  {r.belegart === 'gutschrift' ? '− ' : ''}{fmtEuroMitZeichen(r.summe_brutto)}
                </td>
              </tr>
            )
          }} />
        </Abschnitt>
      )}

      {eingang.length > 0 && (
        <Abschnitt titel="Eingangsrechnungen" anzahl={eingang.length}
          zusatz={<Link href="/rechnungen/verbindlichkeiten" className="text-xs text-hs-blue-700 hover:underline">Verbindlichkeiten →</Link>}>
          <Liste zeilen={eingang} zeile={e => {
            const zuSpaet = ueberfaellig(e.faellig_am, heute, e.status === 'offen')
            return (
              <tr key={e.id} className="border-t border-hs-line first:border-t-0">
                <td className="py-1.5 pr-2 whitespace-nowrap text-hs-text-2 align-top">{fmtDatum(e.datum)}</td>
                <td className="py-1.5 pr-2 align-top">
                  <span className="text-hs-text">{e.beschreibung}</span>
                  {e.rechnungsnummer && <span className="block text-[11px] text-hs-tertiary font-mono">{e.rechnungsnummer}</span>}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  <span className={erStatusKlasse(e.status, zuSpaet)}>{zuSpaet ? 'Überfällig' : ER_STATUS_LABEL[e.status] ?? e.status}</span>
                </td>
                <td className="py-1.5 text-right whitespace-nowrap betrag align-top">{fmtEuroMitZeichen(e.betrag_brutto)}</td>
              </tr>
            )
          }} />
        </Abschnitt>
      )}
    </Rahmen>
  )
}

export function BuchhaltungKarteLaden() {
  return (
    <Rahmen>
      <p className="text-sm text-hs-text-2">Buchungen werden geladen …</p>
    </Rahmen>
  )
}
