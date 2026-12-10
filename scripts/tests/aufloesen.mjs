import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src')

export async function resolve(spezifikation, kontext, weiter) {
  let ziel = null
  if (spezifikation.startsWith('@/')) ziel = path.join(SRC, spezifikation.slice(2))
  else if (spezifikation.startsWith('.') && kontext.parentURL?.startsWith('file:') && !path.extname(spezifikation)) {
    ziel = path.resolve(path.dirname(fileURLToPath(kontext.parentURL)), spezifikation)
  }
  if (ziel) {
    for (const kandidat of [ziel, `${ziel}.ts`, `${ziel}.tsx`, path.join(ziel, 'index.ts')]) {
      if (existsSync(kandidat) && path.extname(kandidat)) return { url: pathToFileURL(kandidat).href, shortCircuit: true }
    }
  }
  return weiter(spezifikation, kontext)
}
