'use client'

// ── software:112 Mandanten: Tabelle + Verknüpfung + Zahlungs-Sync ─────────────
// Admin-only (siehe page.tsx). Verknüpfung ist bewusst lose (kein FK, anderes
// Supabase-Projekt) – s112_tenant_id auf firmen.

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { RefreshCw, Link2, Unlink, Plus } from 'lucide-react'
import { fmtDatum, fmtEuroMitZeichen } from '@/lib/format'
import KundenSuche from '@/components/crm/KundenSuche'
import {
  verknuepfeFirmaAction, entknuepfeFirmaAction, firmaAusMandantAnlegenAction,
  stripeAbgleichAction, ordneStripeKundeZuAction,
} from './actions'
import type { AbgleichErgebnis } from '@/lib/stripe/ereignisse'

export type FirmaOption = { id: string; name: string }
export type MandantRow = {
  id: string; name: string; aktiv: boolean; erstelltAm: string
  stripeStatus: string | null; stripePlan: string | null; stripePeriodenEnde: string | null
  firma: { id: string; name: string } | null
}

const PLAN_LABEL: Record<string, string> = {
  base: 'Starter', ki_basic: 'Professional', ki_standard: 'Professional+', ki_unlimited: 'Enterprise',
}
const STATUS_META: Record<string, { label: string; cls: string }> = {
  trialing:           { label: 'Testphase',          cls: 'bg-hs-blue-50 text-hs-blue-700' },
  active:             { label: 'Aktiv',               cls: 'bg-hs-ok-bg text-hs-ok-fg' },
  past_due:           { label: 'Zahlung offen',      cls: 'bg-hs-warn-bg text-hs-warn-fg' },
  unpaid:             { label: 'Unbezahlt',          cls: 'bg-hs-err-bg text-hs-err-fg' },
  canceled:           { label: 'Gekündigt',          cls: 'bg-gray-100 text-gray-600' },
  cancelled:          { label: 'Gekündigt',          cls: 'bg-gray-100 text-gray-600' },
  paused:             { label: 'Pausiert',            cls: 'bg-gray-100 text-gray-600' },
  incomplete:         { label: 'Zahlung ausstehend', cls: 'bg-hs-warn-bg text-hs-warn-fg' },
  incomplete_expired: { label: 'Abgelaufen',         cls: 'bg-gray-100 text-gray-500' },
}

function StatusBadge({ status }: { status: string | null }) {
  if (!status) return <span className="text-[12px] text-hs-tertiary">–</span>
  const meta = STATUS_META[status] ?? { label: status, cls: 'bg-gray-100 text-gray-600' }
  return <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${meta.cls}`}>{meta.label}</span>
}

function VerknuepfenZelle({ mandantId, unverknuepfteFirmen }: { mandantId: string; unverknuepfteFirmen: FirmaOption[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [modus, setModus] = useState<'waehlen' | 'neu'>(unverknuepfteFirmen.length > 0 ? 'waehlen' : 'neu')
  const [firmaId, setFirmaId] = useState('')
  const [neuerName, setNeuerName] = useState('')
  const [fehler, setFehler] = useState<string | null>(null)

  function verknuepfen() {
    setFehler(null)
    start(async () => {
      const res = modus === 'neu'
        ? await firmaAusMandantAnlegenAction(mandantId, neuerName)
        : await verknuepfeFirmaAction(mandantId, firmaId)
      if (!res.ok) setFehler(res.fehler); else router.refresh()
    })
  }

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {modus === 'waehlen' && unverknuepfteFirmen.length > 0 ? (
        <>
          <div className="w-56">
            <KundenSuche
              items={unverknuepfteFirmen.map(f => ({ id: f.id, label: f.name }))}
              value={firmaId} onChange={setFirmaId} placeholder="Firma suchen …"
            />
          </div>
          <button type="button" disabled={!firmaId || pending} onClick={verknuepfen} className="btn-secondary !px-2 !py-1 text-[11.5px] shrink-0">
            <Link2 size={12} strokeWidth={1.75} /> Verknüpfen
          </button>
          <button type="button" onClick={() => setModus('neu')} className="text-[11.5px] text-hs-tertiary hover:text-hs-text underline shrink-0">oder neu anlegen</button>
        </>
      ) : (
        <>
          <input value={neuerName} onChange={e => setNeuerName(e.target.value)} placeholder="Name der neuen Firma"
            className="form-input !py-2 !text-[13px] w-56" />
          <button type="button" disabled={!neuerName.trim() || pending} onClick={verknuepfen} className="btn-secondary !px-2 !py-1 text-[11.5px] shrink-0">
            <Plus size={12} strokeWidth={1.75} /> Anlegen
          </button>
          {unverknuepfteFirmen.length > 0 && (
            <button type="button" onClick={() => setModus('waehlen')} className="text-[11.5px] text-hs-tertiary hover:text-hs-text underline shrink-0">oder verknüpfen</button>
          )}
        </>
      )}
      {fehler && <span className="text-[11.5px] text-hs-err-fg basis-full">{fehler}</span>}
    </div>
  )
}

function TrennenButton({ firmaId }: { firmaId: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  return (
    <button type="button" title="Verknüpfung aufheben" disabled={pending} className="text-hs-tertiary hover:text-hs-err-fg"
      onClick={() => {
        if (!confirm('Verknüpfung mit dieser Firma aufheben?')) return
        start(async () => { await entknuepfeFirmaAction(firmaId); router.refresh() })
      }}>
      <Unlink size={13} strokeWidth={1.75} />
    </button>
  )
}

export function MandantenTabelle({ rows, unverknuepfteFirmen }: { rows: MandantRow[]; unverknuepfteFirmen: FirmaOption[] }) {
  if (rows.length === 0) return <p className="text-sm text-hs-text-2">Keine Mandanten gefunden.</p>
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-[11.5px] text-hs-text-2 border-b border-hs-line">
            <th className="px-1 py-2 font-semibold">Mandant</th>
            <th className="px-1 py-2 font-semibold min-w-[280px]">CRM-Firma</th>
            <th className="px-1 py-2 font-semibold">Status</th>
            <th className="px-1 py-2 font-semibold">Plan</th>
            <th className="px-1 py-2 font-semibold">Nächste Abrechnung</th>
            <th className="px-1 py-2 font-semibold">Angelegt</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.id} className="border-b border-hs-line last:border-0">
              <td className="px-1 py-2.5">
                <span className="font-medium">{r.name}</span>
                {!r.aktiv && <span className="ml-1.5 text-[10.5px] text-hs-tertiary">(inaktiv)</span>}
              </td>
              <td className="px-1 py-2.5">
                {r.firma ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Link href={`/crm/firmen/${r.firma.id}`} className="text-hs-blue-700 hover:underline">{r.firma.name}</Link>
                    <TrennenButton firmaId={r.firma.id} />
                  </span>
                ) : (
                  <VerknuepfenZelle mandantId={r.id} unverknuepfteFirmen={unverknuepfteFirmen} />
                )}
              </td>
              <td className="px-1 py-2.5"><StatusBadge status={r.stripeStatus} /></td>
              <td className="px-1 py-2.5 text-hs-text-2">{r.stripePlan ? (PLAN_LABEL[r.stripePlan] ?? r.stripePlan) : '–'}</td>
              <td className="px-1 py-2.5 text-hs-text-2 tabular-nums">{r.stripePeriodenEnde ? fmtDatum(r.stripePeriodenEnde) : '–'}</td>
              <td className="px-1 py-2.5 text-hs-tertiary tabular-nums">{fmtDatum(r.erstelltAm)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export type OffeneBewegung = {
  id: string; datum: string; betrag: number; status: 'nicht_zugeordnet' | 'offen'
  kundeId: string | null; kundeName: string | null; rechnungsnummer: string | null; hinweis: string | null
}

/** Abgleich auf Knopfdruck (sonst täglich automatisch) */
export function StripeAbgleichLeiste({ eingerichtet }: { eingerichtet: boolean }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [ergebnis, setErgebnis] = useState<AbgleichErgebnis | null>(null)
  const [fehler, setFehler] = useState<string | null>(null)

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 flex-wrap">
        <button type="button" disabled={pending || !eingerichtet} className="btn-secondary" onClick={() => {
          setFehler(null); setErgebnis(null)
          start(async () => {
            const res = await stripeAbgleichAction()
            if (!res.ok) setFehler(res.fehler); else { setErgebnis(res.data ?? null); router.refresh() }
          })
        }}>
          <RefreshCw size={14} strokeWidth={1.75} className={pending ? 'animate-spin' : ''} />
          {pending ? 'Abgleich läuft …' : 'Jetzt mit Stripe abgleichen'}
        </button>
        <span className="text-[12.5px] text-hs-text-2">
          Zahlungen, Gebühren, Erstattungen und Auszahlungen bucht die Suite von selbst – der Abgleich läuft zusätzlich jeden Morgen.
        </span>
      </div>
      {fehler && <p className="text-[12.5px] text-hs-err-fg">{fehler}</p>}
      {ergebnis && (
        <p className="text-[12.5px] text-hs-text-2">
          {ergebnis.geprueft} Bewegungen geprüft · {ergebnis.neuGebucht} neu gebucht
          {ergebnis.nachtraeglichZugeordnet > 0 && <> · {ergebnis.nachtraeglichZugeordnet} nachträglich zugeordnet</>}
          {ergebnis.wartet > 0 && <> · {ergebnis.wartet} Auszahlung{ergebnis.wartet === 1 ? '' : 'en'} noch unterwegs</>}
          {ergebnis.fehler.length > 0 && <span className="text-hs-err-fg"> · Fehler: {ergebnis.fehler.join('; ')}</span>}
        </p>
      )}
    </div>
  )
}

function ZuordnenZelle({ kundeId, firmen }: { kundeId: string; firmen: FirmaOption[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [firmaId, setFirmaId] = useState('')
  const [fehler, setFehler] = useState<string | null>(null)
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <div className="min-w-[220px]"><KundenSuche items={firmen.map(f => ({ id: f.id, label: f.name }))} value={firmaId} onChange={setFirmaId} placeholder="Firma suchen …" /></div>
        <button type="button" className="btn-secondary !py-1 !px-2 text-[12px]" disabled={pending || !firmaId} onClick={() => {
          setFehler(null)
          start(async () => {
            const res = await ordneStripeKundeZuAction(kundeId, firmaId)
            if (!res.ok) setFehler(res.fehler); else router.refresh()
          })
        }}>
          <Link2 size={13} strokeWidth={1.75} /> {pending ? 'Speichert …' : 'Zuordnen'}
        </button>
      </div>
      {fehler && <p className="text-[11.5px] text-hs-err-fg">{fehler}</p>}
    </div>
  )
}

/** Stripe-Bewegungen, die eine Handlung brauchen: ohne Firma gebucht bzw. von Hand zu buchen */
export function OffeneBewegungen({ zeilen, firmen }: { zeilen: OffeneBewegung[]; firmen: FirmaOption[] }) {
  if (zeilen.length === 0) return <p className="text-[12.5px] text-hs-text-2">Alle Stripe-Zahlungen sind einer Firma zugeordnet.</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr className="table-head text-left">
            <th className="py-2 pr-3">Datum</th><th className="py-2 pr-3">Stripe-Kunde</th><th className="py-2 pr-3">Rechnung</th>
            <th className="py-2 pr-3 text-right">Betrag</th><th className="py-2">Erledigen</th>
          </tr>
        </thead>
        <tbody>
          {zeilen.map(z => (
            <tr key={z.id} className="border-t border-hs-line align-top">
              <td className="py-2 pr-3 whitespace-nowrap">{fmtDatum(z.datum)}</td>
              <td className="py-2 pr-3">{z.kundeName ?? '–'}{z.kundeId && <span className="block text-[11px] text-hs-tertiary font-mono">{z.kundeId}</span>}</td>
              <td className="py-2 pr-3">{z.rechnungsnummer ?? '–'}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap betrag">{fmtEuroMitZeichen(z.betrag)}</td>
              <td className="py-2">
                {z.status === 'nicht_zugeordnet' && z.kundeId
                  ? <ZuordnenZelle kundeId={z.kundeId} firmen={firmen} />
                  : <span className="text-hs-text-2">{z.hinweis ?? 'Bitte von Hand buchen.'}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
