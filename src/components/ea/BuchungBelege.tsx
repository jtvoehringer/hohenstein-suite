'use client'

// ── Belege direkt im Buchungsformular anhängen ───────────────────────────────
// Bestehende Buchung: Datei wird sofort hochgeladen und verknüpft (ea_belege,
// status 'verbucht'). Neue Buchung: Dateien werden vorgemerkt und nach dem
// Speichern über ladeBelegeHoch() an die neue Buchung gehängt.
// Ebenso für Eingangsrechnungen (ea_belege.eingangsrechnung_id): beim Bezahlen wandert
// der Beleg an die entstehende E&A-Ausgabe.

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Download, ExternalLink, FileText, Image as ImageIcon, Loader2, Paperclip, X } from 'lucide-react'

export type BuchungBelegInfo = { id: string; dateiname: string; dateityp?: string | null; url?: string | null; downloadUrl?: string | null }

export const BELEG_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp'
const ERLAUBT = BELEG_ACCEPT.split(',')
// Vercel-Functions nehmen max. 4,5 MB Request-Body an
const MAX_BYTES = 4 * 1024 * 1024

export function pruefeBelegDatei(f: File): string | null {
  if (!ERLAUBT.includes(f.type)) return `${f.name}: nur PDF, JPEG, PNG oder WebP möglich.`
  if (f.size === 0) return `${f.name}: Datei ist leer.`
  if (f.size > MAX_BYTES) return `${f.name}: zu groß (max. 4 MB).`
  return null
}

export type BelegZiel = { transaktion_id?: string; eingangsrechnung_id?: string }

/** Lädt Dateien hoch und verknüpft sie mit Buchung bzw. Eingangsrechnung. Liefert Fehlermeldungen (leer = alles ok). */
export async function ladeBelegeHoch(ziel: BelegZiel, files: File[]): Promise<string[]> {
  const probleme: string[] = []
  for (const file of files) {
    try {
      const fd = new FormData()
      fd.append('file', file)
      if (ziel.transaktion_id) fd.append('transaktion_id', ziel.transaktion_id)
      if (ziel.eingangsrechnung_id) fd.append('eingangsrechnung_id', ziel.eingangsrechnung_id)
      const res = await fetch('/api/buchhaltung/belege', { method: 'POST', body: fd })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) probleme.push(`${file.name}: ${json.error ?? 'Upload fehlgeschlagen'}`)
    } catch {
      probleme.push(`${file.name}: Upload fehlgeschlagen – bitte erneut versuchen.`)
    }
  }
  return probleme
}

type Props = {
  /** Bestehende Buchung → sofortiger Upload; ohne → Vormerken (vorgemerkt/onVorgemerkt) */
  transaktionId?: string
  /** Bestehende Eingangsrechnung → sofortiger Upload */
  eingangsrechnungId?: string
  vorhanden?: BuchungBelegInfo[]
  vorgemerkt?: File[]
  onVorgemerkt?: (files: File[]) => void
  disabled?: boolean
}

export default function BuchungBelege({ transaktionId, eingangsrechnungId, vorhanden = [], vorgemerkt = [], onVorgemerkt, disabled = false }: Props) {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [laeuft, setLaeuft] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [fehler, setFehler] = useState<string[]>([])

  async function handleFiles(list: FileList | null) {
    if (!list || list.length === 0) return
    const files = Array.from(list)
    const probleme: string[] = []
    const ok = files.filter(f => { const p = pruefeBelegDatei(f); if (p) probleme.push(p); return !p })
    if (inputRef.current) inputRef.current.value = ''
    const ziel: BelegZiel | null = transaktionId ? { transaktion_id: transaktionId } : eingangsrechnungId ? { eingangsrechnung_id: eingangsrechnungId } : null
    if (ziel) {
      if (ok.length > 0) {
        setLaeuft(true)
        probleme.push(...await ladeBelegeHoch(ziel, ok))
        setLaeuft(false)
        router.refresh()
      }
    } else {
      onVorgemerkt?.([...vorgemerkt, ...ok])
    }
    setFehler(probleme)
  }

  const sperre = disabled || laeuft

  return (
    <div>
      <label className="form-label">Beleg (PDF oder Foto)</label>

      {(vorhanden.length > 0 || vorgemerkt.length > 0) && (
        <ul className="mb-2 divide-y divide-hs-line rounded-lg border border-hs-line">
          {vorhanden.map(b => {
            const istBild = String(b.dateityp ?? '').startsWith('image/')
            return (
              <li key={b.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                {istBild ? <ImageIcon size={16} strokeWidth={1.75} className="text-hs-text-2 shrink-0" /> : <FileText size={16} strokeWidth={1.75} className="text-hs-text-2 shrink-0" />}
                <Link href={`/buchhaltung/belege/${b.id}`} className="flex-1 min-w-0 truncate text-hs-blue-700 hover:underline">{b.dateiname}</Link>
                {b.url && (
                  <a href={b.url} target="_blank" rel="noopener noreferrer" title="Öffnen" className="p-1 rounded text-hs-text-2 hover:text-hs-blue-700 hover:bg-hs-bg">
                    <ExternalLink size={15} strokeWidth={1.75} />
                  </a>
                )}
                {b.downloadUrl && (
                  <a href={b.downloadUrl} title="Herunterladen" className="p-1 rounded text-hs-text-2 hover:text-hs-blue-700 hover:bg-hs-bg">
                    <Download size={15} strokeWidth={1.75} />
                  </a>
                )}
              </li>
            )
          })}
          {vorgemerkt.map((f, i) => (
            <li key={`neu-${i}`} className="flex items-center gap-2 px-3 py-2 text-sm">
              <Paperclip size={16} strokeWidth={1.75} className="text-hs-text-2 shrink-0" />
              <span className="flex-1 min-w-0 truncate">{f.name}</span>
              <span className="text-xs text-hs-text-2">wird beim Speichern angehängt</span>
              <button type="button" disabled={sperre} title="Entfernen"
                onClick={() => onVorgemerkt?.(vorgemerkt.filter((_, j) => j !== i))}
                className="p-1 rounded text-hs-text-2 hover:text-hs-err-fg hover:bg-hs-err-bg">
                <X size={15} strokeWidth={1.75} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div
        className={`rounded-lg border-2 border-dashed px-4 py-3 text-center transition-colors ${dragOver ? 'border-hs-blue-300 bg-hs-blue-50' : 'border-hs-line-str bg-white'}`}
        onDragOver={e => { e.preventDefault(); if (!sperre) setDragOver(true) }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => { e.preventDefault(); setDragOver(false); if (!sperre) handleFiles(e.dataTransfer.files) }}
      >
        <input ref={inputRef} id="buchung-beleg-input" type="file" multiple className="hidden"
          accept={BELEG_ACCEPT} disabled={sperre} onChange={e => handleFiles(e.target.files)} />
        <label htmlFor="buchung-beleg-input" className={`inline-flex items-center gap-2 text-sm ${sperre ? 'cursor-wait text-hs-text-2' : 'cursor-pointer text-hs-text'}`}>
          {laeuft
            ? <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-hs-blue-500" />
            : <Paperclip size={16} strokeWidth={1.75} className="text-hs-blue-500" />}
          {laeuft ? 'Wird hochgeladen …' : 'PDF anhängen – hierher ziehen oder klicken'}
        </label>
        <p className="text-xs text-hs-text-2 mt-0.5">PDF, JPEG, PNG oder WebP · max. 4 MB je Datei</p>
      </div>

      {fehler.length > 0 && (
        <ul className="mt-2 text-xs text-hs-err-fg space-y-0.5">
          {fehler.map((f, i) => <li key={i}>{f}</li>)}
        </ul>
      )}
    </div>
  )
}
