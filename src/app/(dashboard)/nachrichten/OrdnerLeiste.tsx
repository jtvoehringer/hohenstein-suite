'use client'

// Ordnerleiste des Nachrichten-Moduls (Vorbild software:112): Ordnerbaum mit
// Unterordnern und Zählern, auf- und zuklappbar; eigene Ordner anlegen,
// umbenennen und löschen; Nachrichten per Ziehen auf einen Ordner verschieben.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Inbox, Send, FileText, Trash2, AlertOctagon, Archive, Folder, FolderPlus, ChevronRight, MoreHorizontal, Pencil, Loader2 } from 'lucide-react'
import type { OrdnerInfo } from '@/lib/email/types'

export function OrdnerIcon({ su }: { su: string | null }) {
  const p = { size: 15, strokeWidth: 1.75 }
  switch (su) {
    case '\\Inbox':   return <Inbox {...p} />
    case '\\Sent':    return <Send {...p} />
    case '\\Drafts':  return <FileText {...p} />
    case '\\Trash':   return <Trash2 {...p} />
    case '\\Junk':    return <AlertOctagon {...p} />
    case '\\Archive': return <Archive {...p} />
    default:          return <Folder {...p} />
  }
}

const ZUGEKLAPPT_SCHLUESSEL = 'hs_mail_ordner_zu'

type Bearbeitung =
  | { art: 'neu'; eltern: string | null }
  | { art: 'umbenennen'; path: string }

export default function OrdnerLeiste({
  folders, aktiv, darfVerwalten, onWaehlen, onGeaendert, onDrop, onFehler,
}: {
  folders: OrdnerInfo[]
  aktiv: string
  darfVerwalten: boolean
  onWaehlen: (path: string) => void
  /** Ordner wurde angelegt/umbenannt/gelöscht; neuerPfad: zu öffnender Ordner (null = Posteingang, undefined = Auswahl bleibt) */
  onGeaendert: (meldung: string, neuerPfad?: string | null) => void
  onDrop: (vonOrdner: string, uids: number[], ziel: string) => void
  onFehler: (text: string) => void
}) {
  const [zu, setZu] = useState<Set<string>>(new Set())
  const [menue, setMenue] = useState<string | null>(null)
  const [bearbeitung, setBearbeitung] = useState<Bearbeitung | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [loeschen, setLoeschen] = useState<OrdnerInfo | null>(null)
  const [dropZiel, setDropZiel] = useState<string | null>(null)
  const menueRef = useRef<HTMLDivElement>(null)

  // Zugeklappte Ordner je Browser merken
  useEffect(() => {
    try {
      const roh = localStorage.getItem(ZUGEKLAPPT_SCHLUESSEL)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage erst nach dem Einhängen lesen (sonst Hydration-Fehler)
      if (roh) setZu(new Set(JSON.parse(roh) as string[]))
    } catch { /* ohne gespeicherten Zustand */ }
  }, [])
  function klappen(path: string) {
    setZu(prev => {
      const n = new Set(prev); if (n.has(path)) n.delete(path); else n.add(path)
      try { localStorage.setItem(ZUGEKLAPPT_SCHLUESSEL, JSON.stringify([...n])) } catch { /* egal */ }
      return n
    })
  }

  // Menü bei Klick daneben schließen
  useEffect(() => {
    if (!menue) return
    const zu = (e: MouseEvent) => { if (menueRef.current && !menueRef.current.contains(e.target as Node)) setMenue(null) }
    document.addEventListener('mousedown', zu)
    return () => document.removeEventListener('mousedown', zu)
  }, [menue])

  // Sichtbar = kein Vorfahre zugeklappt
  const sichtbar = useMemo(() => {
    const nachPfad = new Map(folders.map(f => [f.path, f]))
    return folders.filter(f => {
      let e = f.eltern
      while (e) { if (zu.has(e)) return false; e = nachPfad.get(e)?.eltern ?? null }
      return true
    })
  }, [folders, zu])

  function starteNeu(eltern: string | null) {
    setMenue(null); setLoeschen(null); setName('')
    setBearbeitung({ art: 'neu', eltern })
    if (eltern && zu.has(eltern)) klappen(eltern)
  }
  function starteUmbenennen(f: OrdnerInfo) {
    setMenue(null); setLoeschen(null); setName(f.name)
    setBearbeitung({ art: 'umbenennen', path: f.path })
  }

  async function anfrage(method: 'POST' | 'PATCH' | 'DELETE', body: object) {
    const res = await fetch('/api/nachrichten/folders', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    return { res, data }
  }

  async function speichern() {
    if (!bearbeitung || !name.trim()) return
    setBusy(true)
    try {
      if (bearbeitung.art === 'neu') {
        const { res, data } = await anfrage('POST', { name: name.trim(), eltern: bearbeitung.eltern })
        if (!res.ok) { onFehler(data.fehler ?? 'Ordner konnte nicht angelegt werden.'); return }
        setBearbeitung(null)
        onGeaendert(`Ordner „${name.trim()}" angelegt.`)
      } else {
        const alt = bearbeitung.path
        const { res, data } = await anfrage('PATCH', { path: alt, name: name.trim() })
        if (!res.ok) { onFehler(data.fehler ?? 'Ordner konnte nicht umbenannt werden.'); return }
        setBearbeitung(null)
        onGeaendert(`Ordner in „${name.trim()}" umbenannt.`, aktiv === alt || aktiv.startsWith(alt) ? (data.path ?? undefined) : undefined)
      }
    } catch (e) { onFehler(String(e)) }
    finally { setBusy(false) }
  }

  async function loeschenAusfuehren(f: OrdnerInfo) {
    setBusy(true)
    try {
      const { res, data } = await anfrage('DELETE', { path: f.path })
      if (!res.ok) { onFehler(data.fehler ?? 'Ordner konnte nicht gelöscht werden.'); return }
      setLoeschen(null)
      const n = Number(data.verschoben ?? 0)
      onGeaendert(`Ordner „${f.name}" gelöscht${n ? ` – ${n === 1 ? '1 Nachricht' : `${n} Nachrichten`} in den Papierkorb verschoben` : ''}.`, aktiv === f.path ? null : undefined)
    } catch (e) { onFehler(String(e)) }
    finally { setBusy(false) }
  }

  function eingabe(einrueckung: number) {
    return (
      <form key="eingabe" onSubmit={e => { e.preventDefault(); void speichern() }}
        className="flex items-center gap-1 py-1 pr-2" style={{ paddingLeft: `${10 + einrueckung * 14}px` }}>
        <input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={80}
          onKeyDown={e => { if (e.key === 'Escape') setBearbeitung(null) }}
          placeholder="Ordnername" aria-label="Ordnername"
          className="input py-1 px-2 text-[12.5px] flex-1 min-w-0" />
        <button type="submit" disabled={busy || !name.trim()} className="btn-primary py-1 px-2 text-[12px]">
          {busy ? <Loader2 size={13} className="animate-spin" /> : 'OK'}
        </button>
      </form>
    )
  }

  const zeilen: React.ReactNode[] = []
  for (const f of sichtbar) {
    const umbenennenHier = bearbeitung?.art === 'umbenennen' && bearbeitung.path === f.path
    if (umbenennenHier) { zeilen.push(<div key={f.path}>{eingabe(f.ebene)}</div>); continue }
    const istAktiv = f.path === aktiv
    zeilen.push(
      <div key={f.path} className="relative group">
        <div role="button" tabIndex={0}
          onClick={() => onWaehlen(f.path)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onWaehlen(f.path) } }}
          onDragOver={e => { if (e.dataTransfer.types.includes('application/x-hs-mail') && f.path !== aktiv) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropZiel(f.path) } }}
          onDragLeave={() => setDropZiel(z => z === f.path ? null : z)}
          onDrop={e => {
            e.preventDefault(); setDropZiel(null)
            try {
              const d = JSON.parse(e.dataTransfer.getData('application/x-hs-mail')) as { folder: string; uids: number[] }
              if (d.folder !== f.path && d.uids?.length) onDrop(d.folder, d.uids, f.path)
            } catch { /* kein gültiger Inhalt */ }
          }}
          title={`${f.name} – ${f.total} Nachricht${f.total === 1 ? '' : 'en'}${f.unread ? `, ${f.unread} ungelesen` : ''}`}
          className={`flex items-center gap-1.5 py-1.5 pr-2 rounded-md mx-1 cursor-pointer text-[13px] select-none
            ${dropZiel === f.path ? 'bg-hs-blue-100 ring-1 ring-hs-blue-700' : istAktiv ? 'bg-white text-hs-blue-700 font-semibold shadow-xs' : 'text-hs-text-1 hover:bg-white'}`}
          style={{ paddingLeft: `${4 + f.ebene * 14}px` }}>
          {f.hatUnterordner ? (
            <button type="button" onClick={e => { e.stopPropagation(); klappen(f.path) }}
              aria-label={zu.has(f.path) ? 'Unterordner anzeigen' : 'Unterordner ausblenden'}
              className="w-4 h-4 inline-flex items-center justify-center text-hs-tertiary hover:text-hs-text shrink-0">
              <ChevronRight size={13} strokeWidth={2} className={`transition-transform ${zu.has(f.path) ? '' : 'rotate-90'}`} />
            </button>
          ) : <span className="w-4 shrink-0" />}
          <span className={istAktiv ? 'text-hs-blue-700' : 'text-hs-text-2'}><OrdnerIcon su={f.specialUse} /></span>
          <span className="flex-1 truncate">{f.name}</span>
          {f.unread > 0 && <span className={`font-mono text-[11px] text-hs-blue-700 font-semibold ${darfVerwalten ? 'group-hover:hidden' : ''}`}>{f.unread}</span>}
          {darfVerwalten && (
            <button type="button" onClick={e => { e.stopPropagation(); setMenue(m => m === f.path ? null : f.path) }}
              aria-label={`Aktionen für Ordner ${f.name}`}
              className={`w-5 h-5 items-center justify-center rounded-sm text-hs-tertiary hover:text-hs-text hover:bg-hs-bg ${menue === f.path ? 'inline-flex' : 'hidden group-hover:inline-flex'}`}>
              <MoreHorizontal size={14} />
            </button>
          )}
        </div>
        {menue === f.path && (
          <div ref={menueRef} className="absolute right-2 top-8 z-20 w-48 rounded-md border border-hs-line bg-white shadow-md py-1 text-[12.5px]">
            <button onClick={() => starteNeu(f.path)} className="w-full text-left px-3 py-1.5 hover:bg-hs-bg inline-flex items-center gap-2"><FolderPlus size={14} /> Unterordner anlegen</button>
            {f.eigen && <button onClick={() => starteUmbenennen(f)} className="w-full text-left px-3 py-1.5 hover:bg-hs-bg inline-flex items-center gap-2"><Pencil size={14} /> Umbenennen</button>}
            {f.eigen && <button onClick={() => { setMenue(null); setBearbeitung(null); setLoeschen(f) }} className="w-full text-left px-3 py-1.5 hover:bg-hs-err-bg text-hs-err-fg inline-flex items-center gap-2"><Trash2 size={14} /> Ordner löschen</button>}
            {!f.eigen && <p className="px-3 py-1.5 text-[11.5px] text-hs-tertiary">Standardordner lassen sich nicht umbenennen oder löschen.</p>}
          </div>
        )}
        {loeschen?.path === f.path && (
          <div className="mx-1 my-1 rounded-md border border-hs-err-fg/30 bg-hs-err-bg px-2.5 py-2 text-[12px] space-y-1.5">
            <p className="text-hs-err-fg">
              Ordner „{f.name}" löschen?
              {f.hatUnterordner ? ' Er enthält Unterordner – diese bitte zuerst löschen.' : f.total > 0 ? ` ${f.total === 1 ? 'Die Nachricht wandert' : `Die ${f.total} Nachrichten wandern`} in den Papierkorb.` : ''}
            </p>
            <div className="flex gap-1.5">
              <button onClick={() => loeschenAusfuehren(f)} disabled={busy || f.hatUnterordner} className="btn-danger py-1 px-2.5 text-[12px]">
                {busy ? <Loader2 size={13} className="animate-spin" /> : 'Löschen'}
              </button>
              <button onClick={() => setLoeschen(null)} className="btn-secondary py-1 px-2.5 text-[12px]">Abbrechen</button>
            </div>
          </div>
        )}
      </div>,
    )
    // Eingabe für neuen Unterordner direkt unter dem Elternordner (bzw. nach seinen Unterordnern)
    if (bearbeitung?.art === 'neu' && bearbeitung.eltern) {
      const idx = sichtbar.indexOf(f)
      const naechster = sichtbar[idx + 1]
      const elternOrdner = folders.find(x => x.path === bearbeitung.eltern)
      const istTeilbaum = (x: OrdnerInfo | undefined): boolean => {
        let e = x?.eltern ?? null
        while (e) { if (e === bearbeitung.eltern) return true; e = folders.find(y => y.path === e)?.eltern ?? null }
        return false
      }
      if ((f.path === bearbeitung.eltern || istTeilbaum(f)) && !istTeilbaum(naechster) && elternOrdner) {
        zeilen.push(<div key="neu-unter">{eingabe(elternOrdner.ebene + 1)}</div>)
      }
    }
  }

  return (
    <div className="hidden md:flex w-56 shrink-0 bg-hs-bg border-r border-hs-line flex-col min-h-0">
      <div className="px-3 pt-3 pb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-hs-tertiary">Ordner</span>
        {darfVerwalten && (
          <button type="button" onClick={() => starteNeu(null)} title="Neuen Ordner anlegen"
            className="inline-flex items-center gap-1 text-[12px] text-hs-blue-700 hover:underline">
            <FolderPlus size={14} strokeWidth={1.75} /> Neu
          </button>
        )}
      </div>
      <nav className="flex-1 overflow-y-auto pb-2 space-y-px" aria-label="E-Mail-Ordner">
        {folders.length === 0 && <p className="px-3 py-2 text-[12.5px] text-hs-text-2">Ordner werden geladen …</p>}
        {zeilen}
        {bearbeitung?.art === 'neu' && !bearbeitung.eltern && eingabe(0)}
      </nav>
      <p className="px-3 py-2 border-t border-hs-line text-[11px] text-hs-tertiary leading-snug">
        Nachrichten auf einen Ordner ziehen, um sie zu verschieben.
      </p>
    </div>
  )
}
