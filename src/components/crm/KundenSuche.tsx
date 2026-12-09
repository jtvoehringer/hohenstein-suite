'use client'

import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'

export type SucheItem = {
  id: string
  label: string
  sub?: string | null
  /** zusätzliche Suchbegriffe (z. B. Kontaktnamen einer Firma); ein Treffer darin wird als Hinweis angezeigt */
  zusatz?: string[]
}

/** Für die Suche normalisieren: klein, ohne Akzente/Umlautpunkte, Sonderzeichen weg („IC&P“ → „icp“, „Jörgen“ → „jorgen“) */
function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
}

/** Alle Suchwörter müssen vorkommen */
function passt(text: string, woerter: string[]): boolean {
  const t = norm(text)
  return woerter.every(w => t.includes(w))
}

/** Typeahead für Kontakt-/Firmenauswahl. Gibt die gewählte ID über `onChange` zurück (leer = keine Auswahl). */
export default function KundenSuche({
  items, value, onChange, placeholder, name, disabled = false,
}: {
  items: SucheItem[]
  value: string
  onChange: (v: string) => void
  placeholder?: string
  /** optional: hidden input mit diesem Namen für FormData */
  name?: string
  disabled?: boolean
}) {
  const [query, setQuery] = useState('')
  const [open,  setOpen]  = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const selected = items.find(i => i.id === value)
  const q = query.trim().toLowerCase()
  const woerter = norm(query).split(' ').filter(Boolean)
  const treffer: (SucheItem & { ueber?: string })[] = (woerter.length === 0
    ? (q.length === 0 ? items : [])
    : items.flatMap(i => {
        if (passt(`${i.label} ${i.sub ?? ''}`, woerter)) return [i]
        const z = i.zusatz?.find(x => passt(x, woerter))
        return z ? [{ ...i, ueber: z }] : []
      })
  ).slice(0, 40)

  useEffect(() => {
    function handle(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handle)
    return () => document.removeEventListener('mousedown', handle)
  }, [])

  return (
    <div ref={ref} className="relative">
      {name && <input type="hidden" name={name} value={value} />}
      {selected ? (
        <div className="flex items-center gap-1.5 border border-hs-line-str rounded-lg px-3 py-2 bg-hs-bg text-sm">
          <span className="flex-1 truncate text-hs-text">{selected.label}</span>
          {!disabled && <button type="button" onClick={() => { onChange(''); setQuery('') }} aria-label="Auswahl entfernen"
            className="text-hs-text-2 hover:text-hs-text flex-shrink-0">
            <X size={14} strokeWidth={1.75} />
          </button>}
        </div>
      ) : (
        <>
          <input type="text" value={query} className="input" disabled={disabled}
            onChange={e => { setQuery(e.target.value); setOpen(true) }}
            onFocus={() => setOpen(true)}
            placeholder={placeholder ?? 'Suchen …'} />
          {open && treffer.length > 0 && (
            <ul className="absolute z-40 mt-1 w-full bg-white border border-hs-line rounded-lg shadow-lg max-h-52 overflow-y-auto">
              {treffer.map(i => (
                <li key={i.id}
                  onMouseDown={e => { e.preventDefault(); onChange(i.id); setQuery(''); setOpen(false) }}
                  className="px-3 py-2 hover:bg-hs-bg cursor-pointer">
                  <span className="text-sm text-hs-text">{i.label}</span>
                  {i.sub && <span className="text-xs text-hs-text-2 ml-1.5">{i.sub}</span>}
                  {i.ueber && <span className="text-xs text-hs-text-2 ml-1.5">· Kontakt: {i.ueber}</span>}
                </li>
              ))}
            </ul>
          )}
          {open && q.length > 0 && treffer.length === 0 && (
            <div className="absolute z-40 mt-1 w-full bg-white border border-hs-line rounded-lg shadow-lg px-3 py-2 text-xs text-hs-text-2">
              Keine Treffer
            </div>
          )}
        </>
      )}
    </div>
  )
}
