/**
 * Barnens appar — Fågeln, iPad-appen och Quest som maskiner på en egen gård (rad 26376).
 *
 * De är inga containrar, men de är det tråden Enheter bygger, och frågan köksskärmen ska
 * svara på är densamma: syns den, eller är den tyst? Grönt när appen har hört av sig det
 * senaste dygnet, grått annars.
 *
 * Läsvägen är roost.love/api/roostie och ingen annan (beslut rad 129: repot är publikt, så
 * ingen servicenyckel här). Rutten slår ihop nx_barn_enhet.senast_sedd per app och skickar
 * `enheter: [{ app, sek_sedan }]` — inga namn, inga id:n. Saknas fältet, eller går rutten
 * inte att nå, blir varje app `okand` (LAXOR 23: "vet ej" är aldrig grönt).
 *
 * Bygget står här och inte i databasen: det finns ingen tabell för det, bara
 * docs/enheter/karta.md i nexus-repot. Siffrorna är kartans 29 nov 11:00 UTC.
 */

/** Så länge efter senast sedd en app räknas som i bruk. */
export const SEDD_MS = 24 * 60 * 60 * 1000

export const APPAR = [
  { app: 'fageln', namn: 'Fågeln', bygge: 'exe 0.6.3 · Store 0.8.0 väntar' },
  { app: 'ipad', namn: 'iPad-appen', bygge: '1.0.3 (96) TestFlight' },
  { app: 'quest', namn: 'Quest', bygge: 'ingen app än' },
]

function sedan(ms) {
  const min = Math.round(ms / 60000)
  if (min < 60) return `${min} min sedan`
  const tim = Math.round(min / 60)
  if (tim < 48) return `${tim} h sedan`
  return `${Math.round(tim / 24)} dygn sedan`
}

/**
 * Ren funktion: svaret från /api/roostie → maskinrader. Skriver inget och hämtar inget, så
 * reglerna går att prova utan nät.
 */
export function enhetsMaskiner(svar, nu = Date.now()) {
  const lista = Array.isArray(svar?.enheter) ? svar.enheter : null
  return APPAR.map(({ app, namn, bygge }) => {
    const bas = { namn, grupp: 'enheter', logg: [] }
    if (!lista) return { ...bas, status: 'okand', detalj: `${bygge} · ingen mätning`, sistaLogg: 0 }
    const rad = lista.find((x) => x?.app === app)
    const sek = Number(rad?.sek_sedan)
    if (!rad || rad.sek_sedan == null || !Number.isFinite(sek) || sek < 0) {
      return { ...bas, status: 'nere', detalj: `${bygge} · aldrig sedd`, sistaLogg: 0 }
    }
    const ms = sek * 1000
    return {
      ...bas,
      status: ms <= SEDD_MS ? 'ok' : 'nere',
      detalj: `${bygge} · sedd ${sedan(ms)}`,
      // Senast sedd är appens puls: en Fågel som just hört av sig lyser som en arbetande maskin.
      sistaLogg: nu - ms,
    }
  })
}

/** Hämtar /api/roostie med tavlans token. Fel ger okända appar, aldrig ett kastat fel. */
export async function hamtaEnheter() {
  const token = process.env.ROOST_ADMIN_TOKEN || ''
  if (!token) return enhetsMaskiner(null)
  const url = `${process.env.ROOST_ROOSTIE_URL || 'https://roost.love/api/roostie'}?token=${encodeURIComponent(token)}`
  try {
    const svar = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!svar.ok) return enhetsMaskiner(null)
    return enhetsMaskiner(await svar.json())
  } catch {
    return enhetsMaskiner(null)
  }
}
