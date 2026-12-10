// Lader für node:test: löst die Pfade „@/…“ und endungslose relative Importe auf .ts auf
// (Node entfernt die Typen selbst). Aufruf: node --import ./scripts/tests/lader.mjs --test …
import { register } from 'node:module'
register('./aufloesen.mjs', import.meta.url)
