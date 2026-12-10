// Reverse Charge an Eingangsleistungen: Regel der App = CHECK der Datenbank, Rechnung der UVA-Funktion
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { REVERSE_CHARGE_UST_SATZ, reverseChargeMoeglich } from '@/lib/ea/types'

test('Reverse Charge nur an einer Ausgabe mit 0 % USt, nicht erfolgsneutral', () => {
  assert.equal(reverseChargeMoeglich('ausgabe', 0), true)
  assert.equal(reverseChargeMoeglich('ausgabe', 20), false)
  assert.equal(reverseChargeMoeglich('einnahme', 0), false)
  assert.equal(reverseChargeMoeglich('ausgabe', 0, true), false)
  assert.equal(reverseChargeMoeglich(null, null), false)
})

test('Migration: derselbe Steuersatz und dieselbe Bedingung wie in der App', () => {
  const ordner = ['supabase/migrations', 'supabase/entwurf'].flatMap(o => { try { return readdirSync(o).map(d => `${o}/${d}`) } catch { return [] } })
  const datei = ordner.find(d => d.endsWith('ea_reverse_charge.sql'))
  assert.ok(datei, 'Migration ea_reverse_charge fehlt')
  const sql = readFileSync(datei, 'utf8')
  assert.match(sql, new RegExp(`betrag_netto \\* 0\\.${REVERSE_CHARGE_UST_SATZ}\\b`))
  assert.match(sql, /check \(not reverse_charge or \(typ = 'ausgabe' and ust_satz = 0 and not erfolgsneutral\)\)/)
  assert.match(sql, /revoke execute on function berechne_ea_uva\(uuid, smallint, text\) from public, anon;/)
})
