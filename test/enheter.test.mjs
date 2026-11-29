import test from 'node:test'
import assert from 'node:assert/strict'
import { enhetsMaskiner, SEDD_MS } from '../server/enheter.mjs'

const NU = Date.parse('2026-11-29T18:00:00Z')
const status = (lista) => Object.fromEntries(lista.map((m) => [m.namn, m.status]))

test('utan enheter-fält är varje app okänd, aldrig grön (LAXOR 23)', () => {
  for (const svar of [null, {}, { puls: [] }, { enheter: 'trasigt' }]) {
    assert.deepEqual(status(enhetsMaskiner(svar, NU)), { Fågeln: 'okand', 'iPad-appen': 'okand', Quest: 'okand' })
  }
})

test('grön inom ett dygn, grå efter, grå när appen aldrig setts', () => {
  const svar = { enheter: [{ app: 'fageln', sek_sedan: 1800 }, { app: 'ipad', sek_sedan: SEDD_MS / 1000 + 1 }, { app: 'quest', sek_sedan: null }] }
  const lista = enhetsMaskiner(svar, NU)
  assert.deepEqual(status(lista), { Fågeln: 'ok', 'iPad-appen': 'nere', Quest: 'nere' })
  assert.ok(lista.every((m) => m.grupp === 'enheter'))
  assert.equal(lista[0].sistaLogg, NU - 1800 * 1000)
  assert.match(lista[0].detalj, /exe 0\.6\.3 .* sedd 30 min sedan/)
  assert.match(lista[2].detalj, /aldrig sedd/)
})

test('saknad rad och skräpvärden räknas som inte sedd', () => {
  const lista = enhetsMaskiner({ enheter: [{ app: 'fageln', sek_sedan: -5 }, { app: 'ipad', sek_sedan: 'x' }] }, NU)
  assert.deepEqual(status(lista), { Fågeln: 'nere', 'iPad-appen': 'nere', Quest: 'nere' })
})
