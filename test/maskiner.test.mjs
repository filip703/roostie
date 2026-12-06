import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { las, OMSTART_MS } from '../verktyg/maskinlasare.mjs'
import { laesMaskiner, markeraAvstangda } from '../server/maskiner.mjs'

/**
 * Maskinparkens tre lägen ur docker — uppe, nere, omstartad (rad 27629) — provade mot
 * påhittade inspect-svar, utan docker-socket och utan nät.
 */

const NU = Date.parse('2026-12-06T10:30:00Z')
const iso = (msSedan) => new Date(NU - msSedan).toISOString()

test('uppe sedan länge är ok och inte omstartad', () => {
  const l = las({ Created: iso(9e8), RestartCount: 0, State: { Running: true, StartedAt: iso(9e8) } }, NU)
  assert.equal(l.status, 'ok')
  assert.equal(l.omstartad, undefined)
  assert.match(l.detalj, /^uppe sedan/)
})

test('nyss skapad container är ny, inte omstartad', () => {
  const l = las({ Created: iso(5 * 60e3 + 500), RestartCount: 0, State: { Running: true, StartedAt: iso(5 * 60e3) } }, NU)
  assert.equal(l.status, 'ok')
  assert.equal(l.omstartad, undefined)
})

test('docker har startat om den nyss: omstartad', () => {
  const l = las({ Created: iso(9e8), RestartCount: 2, State: { Running: true, StartedAt: iso(60e3) } }, NU)
  assert.deepEqual([l.status, l.omstartad], ['ok', true])
  assert.match(l.detalj, /^omstartad/)
})

test('omstartad för hand (RestartCount 0, start långt efter Created)', () => {
  const l = las({ Created: iso(9e8), RestartCount: 0, State: { Running: true, StartedAt: iso(60e3) } }, NU)
  assert.equal(l.omstartad, true)
})

test('omstarten bleknar efter en halvtimme', () => {
  const l = las({ Created: iso(9e8), RestartCount: 3, State: { Running: true, StartedAt: iso(OMSTART_MS + 1000) } }, NU)
  assert.equal(l.omstartad, undefined)
})

test('stoppad är nere, felkod och omstartsloop är fel', () => {
  assert.equal(las({ State: { Running: false, ExitCode: 0 } }, NU).status, 'nere')
  assert.equal(las({ State: { Running: false, ExitCode: 137 } }, NU).status, 'fel')
  assert.equal(las({ RestartCount: 9, State: { Restarting: true } }, NU).status, 'fel')
})

test('servern släpper igenom omstartad bara för en färsk ok-maskin', async () => {
  const fil = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maskiner-')), 'maskiner.json')
  const tidigare = process.env.ROOSTIE_MASKINER_FIL
  process.env.ROOSTIE_MASKINER_FIL = fil
  try {
    const maskiner = [
      { namn: 'nexus-dns', status: 'ok', omstartad: true, grupp: 'roost' },
      { namn: 'nexus-stunder', status: 'nere', omstartad: true, grupp: 'hem' },
      { namn: 'adguard', status: 'ok', grupp: 'nat' },
    ]
    fs.writeFileSync(fil, JSON.stringify({ skriven: Date.now(), maskiner }))
    const farsk = Object.fromEntries((await laesMaskiner()).maskiner.map((m) => [m.namn, m.omstartad]))
    assert.deepEqual(farsk, { 'nexus-dns': true, 'nexus-stunder': false, adguard: false })

    // Gammal fil: ingen vet något — varken grönt eller omstartat.
    fs.writeFileSync(fil, JSON.stringify({ skriven: Date.now() - 11 * 60e3, maskiner }))
    const gammal = await laesMaskiner()
    assert.equal(gammal.maskiner.every((m) => m.status === 'okand' && m.omstartad === false), true)
  } finally {
    if (tidigare === undefined) delete process.env.ROOSTIE_MASKINER_FIL
    else process.env.ROOSTIE_MASKINER_FIL = tidigare
  }
})

/**
 * Avstängd med flit (rad 27665): stoppa-agent.sh skriver 'avstangd' i pulsen, docker visar
 * kod 137. Servern ska rita en släckt lykta, inte ett fel — men bara för det som inte går.
 */
test('avstängd med flit: kod 137 blir avstangd, inte fel', () => {
  const l = las({ Created: iso(9e8), State: { Running: false, ExitCode: 137 } }, NU)
  assert.equal(l.status, 'fel')
  const [m] = markeraAvstangda([{ namn: 'nexus-frame', status: l.status, detalj: l.detalj, omstartad: false }], [
    { agent: 'frame', status: 'avstangd' },
  ])
  assert.equal(m.status, 'avstangd')
  assert.match(m.detalj, /^avstängd med flit · avslutade med kod 137/)
})

test('avstangd i pulsen rör inte en container som kör eller som saknar markering', () => {
  const puls = [{ agent: 'skyddsvakt', status: 'avstangd' }, { agent: 'dns', status: 'ok' }]
  const ut = markeraAvstangda(
    [
      { namn: 'nexus-skyddsvakt', status: 'ok', detalj: 'uppe sedan x' },
      { namn: 'nexus-dns', status: 'fel', detalj: 'avslutade med kod 1' },
      { namn: 'nexus-frame', status: 'nere', detalj: 'stoppad' },
      { namn: 'nexus-skyddsvakt2', status: 'okand', detalj: '' },
    ],
    puls
  )
  assert.deepEqual(
    ut.map((m) => m.status),
    ['ok', 'fel', 'nere', 'okand']
  )
})

test('utan puls (läsvägen nere) står allt kvar som docker säger', () => {
  const in_ = [{ namn: 'nexus-frame', status: 'fel', detalj: 'avslutade med kod 137' }]
  assert.deepEqual(markeraAvstangda(in_, undefined), in_)
})
