'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { PenSquare, RefreshCw, Settings, ChevronLeft, ChevronRight, Paperclip, Trash2, FolderInput, Loader2, Mail, MailOpen, X, CornerUpLeft, Users, User } from 'lucide-react'
import type { OrdnerInfo, NachrichtKurz, NachrichtDetail, ListeAntwort } from '@/lib/email/types'
import NachrichtAnsicht from './NachrichtAnsicht'
import OrdnerLeiste, { OrdnerIcon } from './OrdnerLeiste'
import Composer, { type ComposerModus } from './Composer'
import { fmtListenDatum } from './utils'

const PAGE_SIZE = 50

/** Aktive Mailbox wechseln: Cookie setzen (liest der Server in ladeVerbindung) und neu laden */
function mailboxWechseln(ziel: 'privat' | 'gemeinsam') {
  document.cookie = `hs_mail_konto=${ziel === 'gemeinsam' ? 'gemeinsam' : ''}; path=/; max-age=31536000; samesite=lax`
  window.location.reload()
}

export function MailboxWechselButton({ ziel, label }: { ziel: 'privat' | 'gemeinsam'; label: string }) {
  return (
    <button type="button" onClick={() => mailboxWechseln(ziel)} className="btn-secondary">
      {ziel === 'gemeinsam' ? <Users size={16} strokeWidth={1.75} /> : <User size={16} strokeWidth={1.75} />} {label}
    </button>
  )
}

export default function NachrichtenClient({
  eigeneAdresse, signatur, darfSchreiben, smtpBereit, aktivesKonto = 'privat', andereAdresse = null,
}: {
  eigeneAdresse: string
  signatur: string
  darfSchreiben: boolean
  smtpBereit: boolean
  /** aktive Mailbox: persönliches Postfach oder gemeinsame Team-Mailbox */
  aktivesKonto?: 'privat' | 'gemeinsam'
  /** Adresse der jeweils anderen Mailbox (null = nicht eingerichtet) */
  andereAdresse?: string | null
}) {
  const [folders, setFolders]   = useState<OrdnerInfo[]>([])
  const [folder, setFolder]     = useState('INBOX')
  const [page, setPage]         = useState(0)
  const [liste, setListe]       = useState<ListeAntwort | null>(null)
  const [laden, setLaden]       = useState(false)
  const [fehler, setFehler]     = useState<string | null>(null)
  const [hinweis, setHinweis]   = useState<string | null>(null)
  const [keinKonto, setKeinKonto] = useState(false)
  const [selected, setSelected] = useState<NachrichtDetail | null>(null)
  const [detailLaden, setDetailLaden] = useState<number | null>(null)
  const [compose, setCompose]   = useState<{ modus: ComposerModus; original: NachrichtDetail | null } | null>(null)
  /** ungelesene Nachrichten im Posteingang der jeweils anderen Mailbox (null = unbekannt) */
  const [andereUngelesen, setAndereUngelesen] = useState<number | null>(null)
  // Mehrfachauswahl (UIDs im aktuellen Ordner); anker = zuletzt angeklickte Zeile für Umschalt-Klick
  const [auswahl, setAuswahl]   = useState<Set<number>>(new Set())
  const anker = useRef<number | null>(null)
  const [stapelZiel, setStapelZiel] = useState('')
  const [stapelVerschieben, setStapelVerschieben] = useState(false)
  const [stapelLoeschen, setStapelLoeschen] = useState(false)
  const [stapelBusy, setStapelBusy] = useState(false)
  const gen = useRef(0)

  const ladeAndereUngelesen = useCallback(async () => {
    if (!andereAdresse) return
    try {
      const res = await fetch(`/api/nachrichten/folders?konto=${aktivesKonto === 'gemeinsam' ? 'privat' : 'gemeinsam'}`)
      const d = await res.json()
      if (!res.ok || d.fehler) return
      const inbox = (d.folders as OrdnerInfo[] | undefined)?.find(f => f.specialUse === '\\Inbox')
      setAndereUngelesen(inbox?.unread ?? 0)
    } catch { /* Hinweis ist optional – Fehler still ignorieren */ }
  }, [andereAdresse, aktivesKonto])

  const ladeFolders = useCallback(async () => {
    try {
      const res = await fetch('/api/nachrichten/folders')
      const d = await res.json()
      if (!res.ok || d.fehler) { setFehler(d.fehler ?? 'Ordner konnten nicht geladen werden.'); if (d.keinKonto) setKeinKonto(true); return }
      setFolders(d.folders ?? [])
    } catch (e) { setFehler(String(e)) }
  }, [])

  const ladeListe = useCallback(async (f: string, p: number) => {
    const g = ++gen.current
    setLaden(true); setFehler(null)
    try {
      const res = await fetch(`/api/nachrichten/list?folder=${encodeURIComponent(f)}&page=${p}&pageSize=${PAGE_SIZE}`)
      const d = await res.json()
      if (g !== gen.current) return
      if (!res.ok || d.fehler) { setFehler(d.fehler ?? 'Nachrichten konnten nicht geladen werden.'); if (d.keinKonto) setKeinKonto(true); return }
      setListe(d as ListeAntwort)
      // Auswahl auf noch vorhandene Nachrichten beschränken
      const da = new Set((d as ListeAntwort).messages.map(m => m.uid))
      setAuswahl(prev => new Set([...prev].filter(u => da.has(u))))
    } catch (e) { if (g === gen.current) setFehler(String(e)) }
    finally { if (g === gen.current) setLaden(false) }
  }, [])

  useEffect(() => { ladeFolders() }, [ladeFolders])
  useEffect(() => { ladeAndereUngelesen() }, [ladeAndereUngelesen])
  useEffect(() => { ladeListe(folder, page) }, [folder, page, ladeListe])

  function aktualisieren() { ladeFolders(); ladeListe(folder, page); ladeAndereUngelesen() }

  function auswahlZuruecksetzen() {
    setAuswahl(new Set()); anker.current = null
    setStapelVerschieben(false); setStapelLoeschen(false); setStapelZiel('')
  }

  function ordnerWaehlen(path: string) {
    if (path !== folder) { setListe(null); auswahlZuruecksetzen() }
    setFolder(path); setPage(0); setSelected(null); setCompose(null)
  }

  async function oeffnen(m: NachrichtKurz) {
    setCompose(null); setHinweis(null)
    setDetailLaden(m.uid); setSelected(null)
    try {
      const res = await fetch(`/api/nachrichten/message?folder=${encodeURIComponent(folder)}&uid=${m.uid}`)
      const d = await res.json()
      if (!res.ok || d.fehler) { setFehler(d.fehler ?? 'Nachricht konnte nicht geladen werden.'); return }
      setSelected(d as NachrichtDetail)
      if (!m.gelesen) gelesenLokal([m.uid], true)
    } catch (e) { setFehler(String(e)) }
    finally { setDetailLaden(null) }
  }

  /** Gelesen-Status lokal nachziehen (Liste, Ordnerzähler, geöffnete Nachricht) */
  function gelesenLokal(uids: number[], gelesen: boolean) {
    const set = new Set(uids)
    let delta = 0
    for (const m of liste?.messages ?? []) if (set.has(m.uid) && m.gelesen !== gelesen) delta += gelesen ? -1 : 1
    setListe(prev => prev ? { ...prev, messages: prev.messages.map(x => set.has(x.uid) ? { ...x, gelesen } : x) } : prev)
    if (delta) setFolders(prev => prev.map(f => f.path === folder ? { ...f, unread: Math.max(0, f.unread + delta) } : f))
    setSelected(prev => prev && set.has(prev.uid) ? { ...prev, gelesen } : prev)
  }

  /**
   * Nachrichten aus der Liste nehmen (nach Löschen/Verschieben). Ist die
   * geöffnete Nachricht dabei, wird wie in software:112 direkt die nächste
   * (bzw. bei der letzten die vorige) geöffnet.
   */
  function entfernen(uids: number[]) {
    const set = new Set(uids)
    const msgs = liste?.messages ?? []
    let naechste: NachrichtKurz | null = null
    if (selected && set.has(selected.uid)) {
      const idx = msgs.findIndex(m => m.uid === selected.uid)
      const rest = msgs.filter(m => !set.has(m.uid))
      const nachIdx = msgs.slice(idx + 1).find(m => !set.has(m.uid))
      const vorIdx = [...msgs.slice(0, Math.max(0, idx))].reverse().find(m => !set.has(m.uid))
      naechste = idx >= 0 ? (nachIdx ?? vorIdx ?? null) : (rest[0] ?? null)
      setSelected(null)
    }
    setListe(prev => prev ? { ...prev, total: Math.max(0, prev.total - uids.length), messages: prev.messages.filter(x => !set.has(x.uid)) } : prev)
    setAuswahl(prev => new Set([...prev].filter(u => !set.has(u))))
    ladeFolders()
    if (naechste) void oeffnen(naechste)
  }

  async function post(url: string, body: object) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    return { res, data }
  }

  const ordnerName = (path: string) => folders.find(f => f.path === path)?.name ?? path
  const istPapierkorb = folders.find(f => f.path === folder)?.specialUse === '\\Trash'

  async function verschiebeUids(uids: number[], ziel: string, von = folder) {
    if (!uids.length || !ziel || ziel === von) return
    setStapelBusy(true)
    try {
      const { res, data } = await post('/api/nachrichten/move', { folder: von, uids, ziel })
      if (!res.ok) { setFehler(data.fehler ?? 'Verschieben fehlgeschlagen'); return }
      if (von === folder) entfernen(uids)
      else ladeFolders()
      setStapelVerschieben(false); setStapelZiel('')
      setHinweis(`${uids.length === 1 ? 'Nachricht' : `${uids.length} Nachrichten`} nach „${ordnerName(ziel)}" verschoben.`)
    } catch (e) { setFehler(String(e)) }
    finally { setStapelBusy(false) }
  }

  async function loescheUids(uids: number[]) {
    if (!uids.length) return
    setStapelBusy(true); setStapelLoeschen(false)
    try {
      const { res, data } = await post('/api/nachrichten/delete', { folder, uids })
      if (!res.ok) { setFehler(data.fehler ?? 'Löschen fehlgeschlagen'); return }
      entfernen(uids)
      const wort = uids.length === 1 ? 'Nachricht' : `${uids.length} Nachrichten`
      setHinweis(data.art === 'endgueltig' ? `${wort} endgültig gelöscht.` : `${wort} in den Papierkorb verschoben.`)
    } catch (e) { setFehler(String(e)) }
    finally { setStapelBusy(false) }
  }

  async function markiereUids(uids: number[], gelesen: boolean) {
    if (!uids.length) return
    setStapelBusy(true)
    try {
      const { res, data } = await post('/api/nachrichten/flag', { folder, uids, seen: gelesen })
      if (!res.ok) { setFehler(data.fehler ?? 'Markieren fehlgeschlagen'); return }
      gelesenLokal(uids, gelesen)
    } catch (e) { setFehler(String(e)) }
    finally { setStapelBusy(false) }
  }

  function zeileAnklicken(e: React.MouseEvent, m: NachrichtKurz) {
    const msgs = liste?.messages ?? []
    if (e.shiftKey && anker.current != null) {
      const a = msgs.findIndex(x => x.uid === anker.current)
      const b = msgs.findIndex(x => x.uid === m.uid)
      if (a >= 0 && b >= 0) {
        const [von, bis] = a < b ? [a, b] : [b, a]
        setAuswahl(prev => { const n = new Set(prev); for (const x of msgs.slice(von, bis + 1)) n.add(x.uid); return n })
        return
      }
    }
    if (e.ctrlKey || e.metaKey) { umschalten(m.uid); return }
    anker.current = m.uid
    void oeffnen(m)
  }

  function umschalten(uid: number) {
    anker.current = uid
    setAuswahl(prev => { const n = new Set(prev); if (n.has(uid)) n.delete(uid); else n.add(uid); return n })
  }

  function onDragStart(e: React.DragEvent, m: NachrichtKurz) {
    const uids = auswahl.has(m.uid) ? [...auswahl] : [m.uid]
    e.dataTransfer.setData('application/x-hs-mail', JSON.stringify({ folder, uids }))
    e.dataTransfer.effectAllowed = 'move'
  }

  const aktuellerOrdner = folders.find(f => f.path === folder)
  const ungelesenGesamt = folders.find(f => f.specialUse === '\\Inbox')?.unread ?? 0
  const msgs = liste?.messages ?? []
  const alleGewaehlt = msgs.length > 0 && msgs.every(m => auswahl.has(m.uid))
  const auswahlUids = msgs.filter(m => auswahl.has(m.uid)).map(m => m.uid)
  const auswahlUngelesen = msgs.some(m => auswahl.has(m.uid) && !m.gelesen)

  return (
    <div className="flex flex-col h-[calc(100vh-200px)] min-h-[560px]">
      <div className="flex items-center justify-between mb-3 gap-3">
        <div>
          <h1 className="text-2xl inline-flex items-center gap-2">Posteingang {ungelesenGesamt > 0 && <span className="pill bg-hs-blue-50 text-hs-blue-700">{ungelesenGesamt} neu</span>}</h1>
          <p className="text-sm text-hs-text-2 inline-flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1">
              {aktivesKonto === 'gemeinsam' ? <Users size={13} strokeWidth={1.75} /> : <User size={13} strokeWidth={1.75} />}
              {eigeneAdresse}
              {aktivesKonto === 'gemeinsam' && <span className="pill bg-hs-blue-50 text-hs-blue-700">Team</span>}
            </span>
            {andereAdresse && (
              <button type="button" onClick={() => mailboxWechseln(aktivesKonto === 'gemeinsam' ? 'privat' : 'gemeinsam')}
                className="text-hs-blue-700 hover:underline text-[12.5px] inline-flex items-center gap-1.5"
                title={andereUngelesen ? `${andereUngelesen} ungelesene Nachricht(en) in ${andereAdresse}` : 'Zwischen persönlichem Postfach und gemeinsamer Mailbox wechseln'}>
                → {andereAdresse}
                {andereUngelesen != null && andereUngelesen > 0 && (
                  <span className="pill bg-hs-blue-700 text-white">{andereUngelesen} neu</span>
                )}
                {andereUngelesen === 0 && <span className="text-hs-tertiary text-[11px]">(nichts Neues)</span>}
              </button>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={aktualisieren} disabled={laden} className="btn-secondary" title="Aktualisieren">
            <RefreshCw size={16} strokeWidth={1.75} className={laden ? 'animate-spin' : ''} /> Aktualisieren
          </button>
          <Link href="/nachrichten/einstellungen" className="btn-secondary" title="E-Mail-Konto"><Settings size={16} strokeWidth={1.75} /></Link>
          <button onClick={() => { setCompose({ modus: 'neu', original: null }); setSelected(null) }} disabled={!smtpBereit}
            className="btn-primary" title={smtpBereit ? 'Neue Nachricht' : 'SMTP-Zugang fehlt – bitte im E-Mail-Konto ergänzen'}>
            <PenSquare size={16} strokeWidth={1.75} /> Neue Nachricht
          </button>
        </div>
      </div>

      {keinKonto && (
        <div className="card mb-3 py-3 text-[13px] text-hs-warn-fg flex items-center justify-between gap-3">
          <span>{fehler}</span>
          <Link href="/nachrichten/einstellungen" className="btn-secondary py-1.5">E-Mail-Konto einrichten</Link>
        </div>
      )}

      <div className="card p-0 sm:p-0 flex-1 min-h-0 flex overflow-hidden">
        {/* ── Ordnerleiste (wie software:112: Baum mit Unterordnern, Zähler, Ordner verwalten) ── */}
        <OrdnerLeiste folders={folders} aktiv={folder} darfVerwalten={darfSchreiben}
          onWaehlen={ordnerWaehlen}
          onGeaendert={(meldung, neuerPfad) => {
            setHinweis(meldung)
            if (neuerPfad !== undefined) {
              if (neuerPfad === null) ordnerWaehlen('INBOX')
              else ordnerWaehlen(neuerPfad)
            }
            ladeFolders()
          }}
          onDrop={(von, uids, ziel) => verschiebeUids(uids, ziel, von)}
          onFehler={setFehler} />

        {/* ── Mittlere Spalte: Liste ── */}
        <div className="w-[360px] shrink-0 border-r border-hs-line flex flex-col min-h-0 bg-white">
          {/* Ordnerwahl für schmale Bildschirme (Leiste ist dort ausgeblendet) */}
          <div className="md:hidden border-b border-hs-line px-3 py-2">
            <select value={folder} onChange={e => ordnerWaehlen(e.target.value)} className="input py-1.5 text-[13px] w-full">
              {folders.map(f => <option key={f.path} value={f.path}>{' '.repeat(f.ebene * 3)}{f.name}{f.unread ? ` (${f.unread})` : ''}</option>)}
            </select>
          </div>

          {/* Kopf: Ordnername bzw. Aktionen für die Auswahl */}
          <div className="border-b border-hs-line px-3 py-2 flex items-center gap-2 min-h-[44px]">
            <input type="checkbox" aria-label="Alle Nachrichten dieser Seite auswählen" checked={alleGewaehlt}
              ref={el => { if (el) el.indeterminate = auswahlUids.length > 0 && !alleGewaehlt }}
              onChange={() => alleGewaehlt ? auswahlZuruecksetzen() : setAuswahl(new Set(msgs.map(m => m.uid)))}
              disabled={msgs.length === 0} className="h-4 w-4 accent-hs-teal cursor-pointer" />
            {auswahlUids.length === 0 ? (
              <span className="flex-1 min-w-0 inline-flex items-center gap-2">
                <span className="text-hs-blue-700"><OrdnerIcon su={aktuellerOrdner?.specialUse ?? null} /></span>
                <span className="text-[13.5px] font-semibold text-hs-text truncate">{aktuellerOrdner?.name ?? folder}</span>
                {liste && <span className="text-[11.5px] text-hs-tertiary shrink-0">{liste.total}</span>}
              </span>
            ) : (
              <span className="flex-1 min-w-0 flex items-center gap-1">
                <span className="text-[12.5px] font-semibold text-hs-text mr-1 whitespace-nowrap">{auswahlUids.length} ausgewählt</span>
                <button onClick={() => markiereUids(auswahlUids, auswahlUngelesen)} disabled={stapelBusy}
                  className="btn-secondary py-1 px-2" title={auswahlUngelesen ? 'Als gelesen markieren' : 'Als ungelesen markieren'}>
                  {auswahlUngelesen ? <MailOpen size={14} strokeWidth={1.75} /> : <Mail size={14} strokeWidth={1.75} />}
                </button>
                <button onClick={() => { setStapelVerschieben(v => !v); setStapelLoeschen(false) }} disabled={stapelBusy}
                  className={`btn-secondary py-1 px-2 ${stapelVerschieben ? 'bg-hs-blue-50' : ''}`} title="In Ordner verschieben">
                  <FolderInput size={14} strokeWidth={1.75} />
                </button>
                <button onClick={() => { setStapelLoeschen(v => !v); setStapelVerschieben(false) }} disabled={stapelBusy}
                  className="btn-danger py-1 px-2" title={istPapierkorb ? 'Endgültig löschen' : 'Löschen'}>
                  {stapelBusy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} strokeWidth={1.75} />}
                </button>
                <span className="flex-1" />
                <button onClick={auswahlZuruecksetzen} className="text-hs-tertiary hover:text-hs-text p-1" title="Auswahl aufheben"><X size={15} /></button>
              </span>
            )}
          </div>
          {auswahlUids.length > 0 && stapelVerschieben && (
            <div className="border-b border-hs-line px-3 py-2 flex items-center gap-1.5 bg-hs-bg">
              <select value={stapelZiel} onChange={e => setStapelZiel(e.target.value)} className="input py-1.5 text-[12.5px] flex-1">
                <option value="">Zielordner …</option>
                {folders.filter(f => f.path !== folder).map(f => <option key={f.path} value={f.path}>{' '.repeat(f.ebene * 3)}{f.name}</option>)}
              </select>
              <button onClick={() => verschiebeUids(auswahlUids, stapelZiel)} disabled={!stapelZiel || stapelBusy} className="btn-primary py-1.5 px-3">Verschieben</button>
            </div>
          )}
          {auswahlUids.length > 0 && stapelLoeschen && (
            <div className="border-b border-hs-line px-3 py-2 flex items-center gap-1.5 bg-hs-err-bg text-[12.5px]">
              <span className="flex-1 text-hs-err-fg">
                {auswahlUids.length === 1 ? 'Die Nachricht' : `${auswahlUids.length} Nachrichten`} {istPapierkorb ? 'endgültig löschen?' : 'in den Papierkorb verschieben?'}
              </span>
              <button onClick={() => loescheUids(auswahlUids)} className="btn-danger py-1 px-3">Löschen</button>
              <button onClick={() => setStapelLoeschen(false)} className="btn-secondary py-1 px-3">Abbrechen</button>
            </div>
          )}

          {fehler && !keinKonto && (
            <div className="px-4 py-2 text-[12px] text-hs-err-fg bg-hs-err-bg flex items-start gap-2" role="alert">
              <span className="flex-1">{fehler}</span>
              <button onClick={() => setFehler(null)} aria-label="Meldung schließen"><X size={14} /></button>
            </div>
          )}

          {/* Liste */}
          <div className="flex-1 overflow-y-auto divide-y divide-hs-line">
            {laden && !liste && <p className="px-4 py-8 text-center text-[13px] text-hs-text-2 inline-flex w-full justify-center gap-2"><Loader2 size={16} className="animate-spin" /> Nachrichten werden geladen …</p>}
            {msgs.map(m => {
              const aktiv = selected?.uid === m.uid || detailLaden === m.uid
              const gewaehlt = auswahl.has(m.uid)
              const istGesendet = aktuellerOrdner?.specialUse === '\\Sent'
              return (
                <div key={m.uid} role="button" tabIndex={0} draggable
                  onDragStart={e => onDragStart(e, m)}
                  onClick={e => zeileAnklicken(e, m)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void oeffnen(m) } else if (e.key === ' ') { e.preventDefault(); umschalten(m.uid) } else if (e.key === 'Delete') { e.preventDefault(); void loescheUids(gewaehlt ? auswahlUids : [m.uid]) } }}
                  className={`group relative w-full text-left pl-2 pr-4 py-2.5 transition-colors cursor-pointer flex gap-2 ${gewaehlt ? 'bg-hs-blue-50/70' : aktiv ? 'bg-hs-blue-50' : 'hover:bg-hs-bg'} ${aktiv ? 'border-l-2 border-hs-teal' : 'border-l-2 border-transparent'}`}>
                  <span className="pt-0.5" onClick={e => e.stopPropagation()}>
                    <input type="checkbox" checked={gewaehlt} onChange={() => umschalten(m.uid)}
                      onClick={e => { if (e.shiftKey && anker.current != null) { e.preventDefault(); zeileAnklicken(e as unknown as React.MouseEvent, m) } }}
                      aria-label={`Nachricht „${m.betreff}" auswählen`}
                      className={`h-4 w-4 accent-hs-teal cursor-pointer ${gewaehlt || auswahl.size > 0 ? '' : 'opacity-40 group-hover:opacity-100'}`} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`text-[13px] truncate ${m.gelesen ? 'text-hs-text-1' : 'font-bold text-hs-text'}`}>
                        {istGesendet ? (m.an || '–') : (m.vonName || m.von || '–')}
                      </span>
                      <span className="font-mono text-[11px] text-hs-tertiary shrink-0 group-hover:invisible">{fmtListenDatum(m.datum)}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      {m.beantwortet && <CornerUpLeft size={12} strokeWidth={2} className="text-hs-tertiary shrink-0" />}
                      <span className={`text-[12.5px] truncate flex-1 ${m.gelesen ? 'text-hs-text-2' : 'font-semibold text-hs-text'}`}>{m.betreff}</span>
                      {m.hatAnhang && <Paperclip size={12} strokeWidth={2} className="text-hs-tertiary shrink-0" />}
                    </span>
                  </span>
                  {/* Schnellaktionen bei Hover: gelesen umschalten, löschen (springt zur nächsten Nachricht) */}
                  <span className="absolute right-2 top-1.5 hidden group-hover:inline-flex items-center gap-1">
                    <button type="button" onClick={e => { e.stopPropagation(); void markiereUids([m.uid], !m.gelesen) }}
                      title={m.gelesen ? 'Als ungelesen markieren' : 'Als gelesen markieren'}
                      className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-white border border-hs-line text-hs-tertiary hover:text-hs-blue-700">
                      {m.gelesen ? <Mail size={13} strokeWidth={1.75} /> : <MailOpen size={13} strokeWidth={1.75} />}
                    </button>
                    <button type="button" onClick={e => { e.stopPropagation(); void loescheUids([m.uid]) }}
                      title={istPapierkorb ? 'Endgültig löschen' : 'In den Papierkorb verschieben'}
                      className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-white border border-hs-line text-hs-tertiary hover:text-hs-err-fg">
                      <Trash2 size={13} strokeWidth={1.75} />
                    </button>
                  </span>
                </div>
              )
            })}
            {!laden && liste && liste.messages.length === 0 && !fehler && (
              <p className="px-4 py-8 text-center text-[13px] text-hs-text-2">Keine Nachrichten in diesem Ordner.</p>
            )}
          </div>

          {/* Paging */}
          <div className="border-t border-hs-line px-3 py-2 flex items-center justify-between text-[12px] text-hs-text-2">
            <button onClick={() => { auswahlZuruecksetzen(); setPage(p => Math.max(0, p - 1)) }} disabled={page === 0 || laden} className="btn-secondary py-1 px-2 disabled:opacity-40" title="Neuere"><ChevronLeft size={14} /></button>
            <span className="font-mono text-[11px]">
              {liste ? `${liste.total === 0 ? 0 : page * PAGE_SIZE + 1}–${Math.min(liste.total, (page + 1) * PAGE_SIZE)} von ${liste.total}` : '–'}
            </span>
            <button onClick={() => { auswahlZuruecksetzen(); setPage(p => p + 1) }} disabled={!liste || page + 1 >= liste.seiten || laden} className="btn-secondary py-1 px-2 disabled:opacity-40" title="Ältere"><ChevronRight size={14} /></button>
          </div>
        </div>

        {/* ── Rechte Spalte: Inhalt ── */}
        <div className="flex-1 min-w-0 flex flex-col bg-white">
          {hinweis && (
            <div className="px-5 py-2 text-[12.5px] bg-hs-ok-bg text-hs-ok-fg flex items-center justify-between" role="status">
              <span>{hinweis}</span><button onClick={() => setHinweis(null)} aria-label="Hinweis schließen"><X size={14} /></button>
            </div>
          )}
          {compose ? (
            <Composer key={`${compose.modus}-${compose.original?.uid ?? 'neu'}`}
              modus={compose.modus} original={compose.original} eigeneAdresse={eigeneAdresse} signatur={signatur}
              darfSchreiben={darfSchreiben} kontaktInfo={compose.original?.kontaktInfo ?? null}
              onAbbrechen={() => setCompose(null)}
              onGesendet={({ crmHinweis }) => {
                setCompose(null)
                setHinweis(crmHinweis ? `Nachricht gesendet. ${crmHinweis}` : 'Nachricht gesendet.')
                ladeFolders()
                if (aktuellerOrdner?.specialUse === '\\Sent') ladeListe(folder, page)
              }} />
          ) : detailLaden !== null ? (
            <div className="flex-1 flex items-center justify-center text-[13px] text-hs-text-2 gap-2"><Loader2 size={16} className="animate-spin" /> Nachricht wird geladen …</div>
          ) : selected ? (
            <NachrichtAnsicht d={selected} folders={folders} darfSchreiben={darfSchreiben}
              onAntworten={modus => { if (!smtpBereit) { setFehler('SMTP-Zugang fehlt – bitte im E-Mail-Konto ergänzen.'); return } setCompose({ modus, original: selected }) }}
              onGeloescht={uid => { entfernen([uid]); setHinweis(istPapierkorb ? 'Nachricht endgültig gelöscht.' : 'Nachricht in den Papierkorb verschoben.') }}
              onVerschoben={(uid, ziel) => { entfernen([uid]); setHinweis(`Nachricht nach „${ordnerName(ziel)}" verschoben.`) }}
              onGelesenGeaendert={(uid, g) => gelesenLokal([uid], g)}
              onCrmAbgelegt={(uid, id) => setSelected(prev => prev && prev.uid === uid ? { ...prev, crmAktivitaetId: id } : prev)}
              onFehler={setFehler} />
          ) : auswahlUids.length > 1 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-hs-text-2 gap-2">
              <Mail size={28} strokeWidth={1.5} className="text-hs-tertiary" />
              <p className="text-[13px]">{auswahlUids.length} Nachrichten ausgewählt – Aktionen oben in der Liste.</p>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-hs-text-2 gap-2">
              <Mail size={28} strokeWidth={1.5} className="text-hs-tertiary" />
              <p className="text-[13px]">Nachricht auswählen oder eine neue verfassen.</p>
              <p className="text-[11.5px] text-hs-tertiary">Tipp: Mit den Kästchen, Strg-Klick oder Umschalt-Klick mehrere Nachrichten markieren und in einen Ordner ziehen.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
