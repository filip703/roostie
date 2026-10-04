/** Budget-reglaget (rad 2573): golv, förinställningar och bekräftelsetext. Ren logik, dialogen ligger i main.js. */
export const BUDGET_GOLV = 50
export const BUDGET_KNAPPAR = [100, 300, 500]

/** Värdet som får skickas, eller null om det är under golvet / inte ett tal. */
export function giltigBudget(varde) {
  const n = Math.floor(Number(varde))
  return Number.isFinite(n) && n >= BUDGET_GOLV ? n : null
}

/** Förbrukat och gräns för en tråd ur svaret från /api/passbudget. */
export function budgetFor(svar, trad) {
  const b = svar?.budget?.[trad]
  return b ? { grans: Number(b.grans) || 0, forbrukat: Number(b.forbrukat) || 0 } : null
}

export function budgetRad(b) {
  return b ? `${b.forbrukat} av ${b.grans} pass i dag` : 'Förbrukat okänt'
}

/** Under golvet frågar vi inte — då nekar vi. Gränsen är det som stannar hela tråden. */
export function bekraftaText(trad, n, nuvarande) {
  const fran = nuvarande ? ` (nu ${nuvarande.grans})` : ''
  return `${trad}: ${n} pass/dag${fran} — säker?`
}
