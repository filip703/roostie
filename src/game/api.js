import { mergeState } from './merge-state.js'

async function req(url, options) {
  const res = await fetch(url, options)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`)
  return body
}

const post = (url, payload) =>
  req(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

export const fetchThreads = () => req('/api/threads')

/** Loggbokens senaste rader — det billboarden i kolonin visar. */
export const fetchTavlan = () => req('/api/tavlan')

/** Roosts lasvag: agenternas puls, kommandokon och barnens skarmtid. */
export const fetchPuls = () => req('/api/puls')

/** Passtyrning: Starta nu / Pausa / Budget / Nattläge (rad 1882). Bara admin. */
export const styrPass = (trad, typ, varde = null) => post('/api/passtyrning', { trad, typ, varde })

/** Förbrukat/gräns per tråd (rad 2573). Bara admin. */
export const fetchPassBudget = () => req('/api/passbudget')

/** Trådens kö: öppna rader, räknade av Sajts /api/ko (rad 1850). */
export const fetchKo = (trad, kiosk = false) => req(`/api/ko?trad=${encodeURIComponent(trad)}${kiosk ? '&kiosk=1' : ''}`)

/** NUC:ens containrar, som maskinparken ritar. */
export const fetchMaskiner = () => req('/api/maskiner')

/**
 * The colony file, and the base every later save is measured against.
 *
 * `baseUpdatedAt` is the file version this tab last agreed with; `baseSnapshot` is the state as
 * it looked at that moment. The snapshot is the half that matters: without it a conflicted save
 * can only union the two lists, and a union can never express "I un-archived this".
 */
let baseUpdatedAt = 0
let baseSnapshot = null

function adoptBase(state, updatedAt) {
  baseUpdatedAt = Number(updatedAt ?? state?.updatedAt) || 0
  // Cloned, because the page mutates the object it holds. Sharing the reference would let
  // `local` and `base` drift into being the same thing, which reads as "this tab changed
  // nothing" and quietly turns every save back into last-writer-wins.
  baseSnapshot = structuredClone(state)
}

export const fetchState = async () => {
  const state = await req('/api/state')
  adoptBase(state)
  return state
}

/** Enough attempts to get through a burst of saves from another tab, and no more. */
const SAVE_TRIES = 3

/**
 * Save the colony, merging rather than clobbering if another tab got there first.
 *
 * The server answers 409 with what is on disk when this tab's base is stale. That is not a
 * failure to report at the user — it is the normal shape of two tabs being open — so it is
 * merged and re-sent here. The base for the next attempt is the disk state just merged against,
 * which keeps a retry from re-applying edits it has already folded in.
 *
 * Returns the state the caller should hold from now on: the *same object* when nothing
 * conflicted, so the common path never swaps the page's state out from under a click that
 * happened mid-flight, and only a real merge hands back something new.
 */
export async function saveState(state) {
  let local = state
  for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
    const res = await fetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...local, baseUpdatedAt }),
    })
    const body = await res.json().catch(() => ({}))

    if (res.status === 409) {
      local = mergeState(baseSnapshot, local, body)
      adoptBase(body)
      continue
    }
    if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`)
    adoptBase(local, body.updatedAt)
    return local
  }
  // Losing three times running means the other tab is saving faster than we can merge. The
  // caller swallows this: nothing local is lost, and the next save tries again.
  throw new Error('Could not save the colony — another tab kept writing first')
}

/**
 * Hand a thread back to whichever harness owns it — the desktop app comes forward on its own.
 *
 * `ref` is opaque here on purpose: it is whatever that harness's adapter needs to find the
 * thread again, and the browser only ever passes it straight back. Nothing in the UI knows
 * what a Claude Code session id, or a Codex rollout id, actually looks like.
 */
export const openThread = (thread) => {
  /**
   * En tråd som själv vet var den bor (`openUrl`) öppnas i den här webbläsaren, inte av
   * servern. Roosts trådar är samtal i claude.ai, och kolonin kan stå på en köksskärm medan
   * servern kör i en container utan skrivbord — då hade `/api/open` skickat länken till en
   * maskin där ingen sitter. Anropet kommer ur ett klick, så fönstret får öppnas.
   */
  if (thread.openUrl) {
    const fonster = window.open(thread.openUrl, '_blank', 'noopener,noreferrer')
    if (!fonster) throw new Error('Webbläsaren blockerade fönstret — tillåt popup för kolonin')
    return Promise.resolve({ ok: true, url: thread.openUrl })
  }
  return post('/api/open', { harness: thread.harness, ref: thread.ref })
}

/** A brand new thread in a repo, via that harness's own new-session deep link. */
export const newSession = (folder, harness) => post('/api/new-session', { folder, harness })

export const revealFolder = (folder) => post('/api/reveal', { folder })

/**
 * Filips svar till en tråd (Lednings beslut rad 1382).
 *
 * Servern gör resten: bygger raden, ställer den till rätt mottagare och postar den till
 * Loggboken med token ur miljön. Webbläsaren får aldrig veta något om token — kolonin är
 * publikt kod och skärmen står i ett kök.
 *
 * Kastar aldrig. Ett nät som glappar mitt i en mening ska ge ett meddelande i panelen, inte
 * ett rött fel i konsolen som bara utvecklaren ser.
 */
export async function sendSvar(trad, text) {
  try {
    const res = await fetch('/api/svar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trad, text }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body?.ok) return { ok: false, fel: body?.fel || `Servern svarade ${res.status}` }
    return body
  } catch (err) {
    return { ok: false, fel: `Ingen kontakt med kolonin: ${err?.message || err}` }
  }
}
