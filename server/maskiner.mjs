/**
 * Maskinparken — NUC:ens containrar som maskiner på kolonins mark.
 *
 * Servern mäter ingenting själv. En läsare utanför containern (`verktyg/maskinlasare.mjs`,
 * i värdens crontab) skriver en fil, och den här modulen läser den. Det är LAXOR 2: det som
 * rapporterar om maskinerna får inte dö med dem.
 *
 * Kolonin är ingen vakt. Containervakten på NUC:en är sanningen om larm; det här är en bild.
 * Därför gäller också LAXOR 23 åt andra hållet: kan filen inte läsas, eller är den gammal,
 * blir varje maskin `okand` — aldrig `ok`.
 *
 * Filens form: { skriven: <epoch ms>, maskiner: [ { namn, status, grupp, detalj } ] }
 *   status: ok | nere | fel | okand      grupp: roost | nat | hem | data
 *   (avstangd sätts inte av läsaren utan här i servern, se markeraAvstangda — rad 27665)
 *   omstartad: true när en ok-maskin startades om den senaste halvtimmen (rad 27629)
 *   logg: [ { t: <epoch ms>, rad: <maskad text> } ]  — nyast först, max tolv
 */
import fsp from 'node:fs/promises'

/** Äldre mätning än så här är inte en mätning längre. */
const FARSK_MS = 10 * 60 * 1000
const MAX = 80
/** Så många loggrader per maskin släpps vidare till bilden. Resten är dockers arkiv. */
const LOGG_MAX = 12
const NAMN_OK = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/
const STATUS = new Set(['ok', 'nere', 'fel', 'okand'])
const GRUPPER = new Set(['roost', 'nat', 'hem', 'data'])

export async function laesMaskiner() {
  const fil = process.env.ROOSTIE_MASKINER_FIL || ''
  if (!fil) return { maskiner: [], skriven: 0, fel: '' }

  let rad
  try {
    rad = JSON.parse(await fsp.readFile(fil, 'utf8'))
  } catch (err) {
    return { maskiner: [], skriven: 0, fel: `Maskinläsaren har inte skrivit något läsbart: ${err?.message || err}` }
  }

  const skriven = Number(rad?.skriven) || 0
  const gammal = !skriven || Date.now() - skriven > FARSK_MS
  const maskiner = []
  for (const m of Array.isArray(rad?.maskiner) ? rad.maskiner : []) {
    const namn = String(m?.namn || '')
    if (!NAMN_OK.test(namn)) continue
    const status = STATUS.has(m?.status) ? m.status : 'okand'
    maskiner.push({
      namn,
      // Gammal fil = vi vet inte. Att visa gårdagens gröna lampor är värre än att visa mörker.
      status: gammal ? 'okand' : status,
      // Omstartad gäller bara en färsk mätning av en maskin som går.
      omstartad: !gammal && status === 'ok' && m?.omstartad === true,
      grupp: GRUPPER.has(m?.grupp) ? m.grupp : 'hem',
      detalj: String(m?.detalj || '').slice(0, 120),
      // Sista loggraden = enda aktivitetssignalen. Gammal fil betyder att vi inte vet något
      // om arbetet heller, inte att maskinen står stilla.
      sistaLogg: gammal ? 0 : Number(m?.sistaLogg) || 0,
      /**
       * Loggraderna släpps igenom, men servern litar inte på filen: gammal fil ger ingen
       * logg alls (samma regel som statusen — att visa gårdagens rader som om de vore nu är
       * precis det LAXOR 23 förbjuder), och varje rad kapas här igen. Läsaren maskar redan
       * hemligheter; den här kapningen handlar om att en enda rad inte ska kunna spränga
       * panelen eller svaret.
       */
      logg: gammal
        ? []
        : (Array.isArray(m?.logg) ? m.logg : [])
            .slice(0, LOGG_MAX)
            .map((r) => ({ t: Number(r?.t) || 0, rad: String(r?.rad || '').slice(0, 200) }))
            .filter((r) => r.t && r.rad),
    })
    if (maskiner.length >= MAX) break
  }
  maskiner.sort((a, b) => (a.grupp === b.grupp ? a.namn.localeCompare(b.namn) : a.grupp < b.grupp ? -1 : 1))

  const fel = gammal && maskiner.length
    ? `Maskinparken har ingen färsk mätning${skriven ? ` sedan ${new Date(skriven).toLocaleString('sv-SE')}` : ''}`
    : ''
  return { maskiner, skriven, fel }
}

/**
 * AVSTÄNGD MED FLIT ÄR INTE FEL (rad 27665). `docker stop` dödar med SIGKILL när containern
 * inte hinner stänga själv, och då står den som "avslutade med kod 137" — samma bild som en
 * krasch. Skillnaden finns bara i Roost: nexus verktyg/stoppa-agent.sh skriver status
 * 'avstangd' i nx_agent_puls, med agentnamnet = containernamnet utan 'nexus-'. Containervakten
 * läser samma markering och larmar inte; kolonin ska inte heller blinka rött för den.
 *
 * Pulsen kommer ur /api/roostie, som servern redan läser — läsaren på värden får ingen nyckel
 * för det här. Bara en maskin som INTE går kan bli avstängd: startas agenten igen skriver den
 * själv 'ok' i sin puls, och en container som kör är aldrig avstängd vad markeringen än säger.
 */
export function markeraAvstangda(maskiner, puls) {
  const avstangda = new Set(
    (Array.isArray(puls) ? puls : []).filter((p) => p?.status === 'avstangd').map((p) => String(p.agent || ''))
  )
  if (!avstangda.size) return maskiner
  return maskiner.map((m) =>
    (m.status === 'fel' || m.status === 'nere') && avstangda.has(m.namn.replace(/^nexus-/, ''))
      ? { ...m, status: 'avstangd', omstartad: false, detalj: `avstängd med flit · ${m.detalj}`.slice(0, 120) }
      : m
  )
}
