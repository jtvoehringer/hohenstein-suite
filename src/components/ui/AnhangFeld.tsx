'use client'

// ── Anhang-Feld für Formulare (Datencenter-Ablage, Bucket datencenter) ───────
// Bestehender Datensatz (ziel gesetzt): Upload sofort, Liste mit Öffnen/Herunterladen/Löschen.
// Neuer Datensatz (ziel null): Dateien werden vorgemerkt und nach dem Speichern per
// ladeAnhaengeHoch() angehängt. Upload direkt in den Bucket (max. 50 MB).
// Verwendet bei Anlagen und Daueraufträgen.

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Download, Loader2, Paperclip, Trash2, X } from 'lucide-react'
import { dateiHochladen, type UploadZiel } from '@/lib/datencenter/upload'
import { dateiLinkProps } from '@/lib/datencenter/anzeige'

export type AnhangDatei = { id: string; dateiname: string; dateityp: string | null }

/** Lädt Dateien an das Ziel hoch; liefert Fehlermeldungen (leer = alles ok). */
export async function ladeAnhaengeHoch(ziel: UploadZiel, files: File[]): Promise<string[]> {
  const probleme: string[] = []
  for (const f of files) {
    try {
      const res = await dateiHochladen(f, ziel)
      if (!res.ok) probleme.push(`${f.name}: ${res.error}`)
    } catch (err) {
      probleme.push(`${f.name}: ${err instanceof Error ? err.message : 'Upload fehlgeschlagen'}`)
    }
  }
  return probleme
}

type Props = {
  ziel: UploadZiel | null
  vorhanden?: AnhangDatei[]
  vorgemerkt?: File[]
  onVorgemerkt?: (files: File[]) => void
  writeOk?: boolean
  label?: string
  id?: string
}

export default function AnhangFeld({ ziel, vorhanden = [], vorgemerkt = [], onVorgemerkt, writeOk = true, label = 'Anhänge (PDF, Vertrag, Rechnung …)', id = 'anhang-input' }: Props) {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [laeuft, setLaeuft] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [fehler, setFehler] = useState<string[]>([])

  async function handleFiles(list: FileList | null) {
    if (!list || list.length === 0) return
    const files = Array.from(list)
    if (inputRef.current) inputRef.current.value = ''
    setFehler([])
    if (ziel) {
      setLaeuft(true)
      const probleme = await ladeAnhaengeHoch(ziel, files)
      setLaeuft(false)
      setFehler(probleme)
      router.refresh()
    } else {
      onVorgemerkt?.([...vorgemerkt, ...files])
    }
  }

  async function loeschen(d: AnhangDatei) {
    if (!confirm(`Datei „${d.dateiname}" wirklich löschen?`)) return
    const res = await fetch(`/api/datencenter/datei/${d.id}`, { method: 'DELETE' })
    if (!res.ok) { const j = await res.json().catch(() => ({})); setFehler([j.error ?? 'Löschen fehlgeschlagen']); return }
    router.refresh()
  }

  return (
    <div>
      <label className="form-label">{label}</label>
      {(vorhanden.length > 0 || vorgemerkt.length > 0) && (
        <ul className="mb-2 divide-y divide-hs-line rounded-lg border border-hs-line">
          {vorhanden.map(d => (
            <li key={d.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <Paperclip size={15} strokeWidth={1.75} className="text-hs-text-2 shrink-0" />
              <a href={`/api/datencenter/datei/${d.id}`} className="flex-1 min-w-0 truncate text-hs-blue-700 hover:underline" {...dateiLinkProps(d)}>{d.dateiname}</a>
              <a href={`/api/datencenter/datei/${d.id}?download=1`} title="Herunterladen" className="p-1 rounded text-hs-text-2 hover:text-hs-blue-700 hover:bg-hs-bg">
                <Download size={15} strokeWidth={1.75} />
              </a>
              {writeOk && (
                <button type="button" title="Löschen" onClick={() => loeschen(d)} className="p-1 rounded text-hs-text-2 hover:text-hs-err-fg hover:bg-hs-err-bg">
                  <Trash2 size={15} strokeWidth={1.75} />
                </button>
              )}
            </li>
          ))}
          {vorgemerkt.map((f, i) => (
            <li key={`neu-${i}`} className="flex items-center gap-2 px-3 py-2 text-sm">
              <Paperclip size={15} strokeWidth={1.75} className="text-hs-text-2 shrink-0" />
              <span className="flex-1 min-w-0 truncate">{f.name}</span>
              <span className="text-xs text-hs-text-2">wird beim Speichern angehängt</span>
              <button type="button" title="Entfernen" onClick={() => onVorgemerkt?.(vorgemerkt.filter((_, j) => j !== i))}
                className="p-1 rounded text-hs-text-2 hover:text-hs-err-fg hover:bg-hs-err-bg">
                <X size={15} strokeWidth={1.75} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {writeOk && (
        <div
          className={`rounded-lg border-2 border-dashed px-4 py-3 text-center transition-colors ${dragOver ? 'border-hs-blue-300 bg-hs-blue-50' : 'border-hs-line-str bg-white'}`}
          onDragOver={e => { e.preventDefault(); if (!laeuft) setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); if (!laeuft) handleFiles(e.dataTransfer.files) }}
        >
          <input ref={inputRef} id={id} type="file" multiple className="hidden" disabled={laeuft} onChange={e => handleFiles(e.target.files)} />
          <label htmlFor={id} className={`inline-flex items-center gap-2 text-sm ${laeuft ? 'cursor-wait text-hs-text-2' : 'cursor-pointer text-hs-text'}`}>
            {laeuft ? <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-hs-blue-500" /> : <Paperclip size={16} strokeWidth={1.75} className="text-hs-blue-500" />}
            {laeuft ? 'Wird hochgeladen …' : 'PDF anhängen – hierher ziehen oder klicken'}
          </label>
          <p className="text-xs text-hs-text-2 mt-0.5">max. 50 MB je Datei</p>
        </div>
      )}
      {fehler.length > 0 && (
        <ul className="mt-2 text-xs text-hs-err-fg space-y-0.5">{fehler.map((f, i) => <li key={i}>{f}</li>)}</ul>
      )}
    </div>
  )
}
