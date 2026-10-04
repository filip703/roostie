import test from 'node:test'
import assert from 'node:assert/strict'
import { giltigBudget, budgetFor, budgetRad, bekraftaText, BUDGET_KNAPPAR } from '../src/ui/budget.js'

test('golv 50: 10 nekas, 50 och 300 går', () => {
  assert.equal(giltigBudget(10), null)
  assert.equal(giltigBudget('49'), null)
  assert.equal(giltigBudget('abc'), null)
  assert.equal(giltigBudget(50), 50)
  assert.equal(giltigBudget('300'), 300)
})

test('knapparna är 100/300/500 och alla är giltiga', () => {
  assert.deepEqual(BUDGET_KNAPPAR, [100, 300, 500])
  assert.ok(BUDGET_KNAPPAR.every((n) => giltigBudget(n) === n))
})

test('förbrukat/gräns ur passrutten', () => {
  const svar = { budget: { kolonin: { grans: 10, forbrukat: 3 } } }
  assert.equal(budgetRad(budgetFor(svar, 'kolonin')), '3 av 10 pass i dag')
  assert.equal(budgetFor(svar, 'finns-inte'), null)
  assert.equal(budgetRad(null), 'Förbrukat okänt')
})

test('bekräftelsetexten nämner nuvarande gräns', () => {
  assert.equal(bekraftaText('kolonin', 300, { grans: 10, forbrukat: 3 }), 'kolonin: 300 pass/dag (nu 10) — säker?')
})
