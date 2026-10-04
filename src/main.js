import { budgetFor } from './ui/budget.js'
import { visaBudgetDialog } from './ui/budgetdialog.js'
import * as THREE from 'three'
import { medFokus, radFranUrl, markeraKlart, markeraSenare } from './ui/gorsjalv.js'
import './ui/styles.css'
import { DEFAULT_PRESET, Settings, hasStoredSettings } from './core/settings.js'
import { Engine } from './core/engine.js'
import { CameraRig } from './core/camera.js'
import { Colony, STATUS_LABEL, STATUS_ORDER, statusFor, transcriptProgress } from './game/colony.js'
import { Hud } from './ui/hud.js'
import { PLANETS } from './world/planet.js'
import { loadKit } from './world/kit.js'
import { FALTLISTA, JOBB } from './world/maskinpark.js'
import { TRADHOJD } from './world/tradet.js'
import { halltid } from './world/rundtur.js'
import { Forklaring } from './ui/forklaring.js'
import { crewRig, loadCrew } from './agents/crew.js'
import { TIMES } from './world/sky.js'
import {
  fetchThreads,
  fetchTavlan,
  styrPass,
  fetchPassBudget,
  fetchKo,
  fetchMaskiner,
  fetchPuls,
  fetchState,
  saveState,
  openThread,
  newSession,
  sendSvar,
  revealFolder,
} from './game/api.js'
import { Skyltlager } from './ui/skyltlager.js'
import { monteraTavelflode } from './ui/tavelflode-dom.js'
import { hideProject, hiddenCatalog, unhideProject } from './game/hidden-projects.js'

/**
 * Boot and the outer game loop.
 *
 * The one interesting piece of orchestration here is the archive round trip. The harness
 * owns the session records; the colony owns nothing but its own list of what you archived,
 * and that list is written by exactly one writer — this page — so a save from a stale tab
 * can never silently drop an archive. Everything else is wiring.
 */

const POLL_MS = 15000
const app = document.getElementById('app')

app.insertAdjacentHTML(
  'beforeend',
  `<div class="boot"><div class="inner">
     <h1>Bot Crossing</h1>
     <p>Scanning for agent threads…</p>
     <div class="bar"><i></i></div>
   </div></div>`
)

const settings = new Settings()
if (!hasStoredSettings()) settings.applyPreset(DEFAULT_PRESET)

const engine = new Engine(settings).mount(app)
const rig = new CameraRig(engine.camera, engine.canvas, settings)
const colony = new Colony(engine.scene, settings, engine.camera, engine.renderer)

/**
 * `?debug=1` — kolonin läggs på `window.__roostie`.
 *
 * Kolonin går bara att granska i en webbläsare: curl svarar 200 på alla tre API:erna medan
 * sidan står still, och en mast som aldrig byggdes syns inte på någon skärmbild där den råkar
 * stå bakom en maskin. Med den här kroken går det att FRÅGA scenen i stället för att gissa
 * ur en bild. Den finns bara när man ber om den — köksskärmen får aldrig se den.
 */
if (new URLSearchParams(location.search).get('debug') === '1') {
  // `rig` med: utan den går det inte att STÄLLA kameran från en riggbild, och en riggbild
  // som inte kan välja utsikt kan bara fotografera de fem utsikter panelen råkar ha knappar
  // för. Holkarna sitter inte på någon av dem.
  window.__roostie = { colony, engine, settings, rig }
  /**
   * Felfällan. Ett kast som fångas av ett tomt `.catch(() => {})` någonstans i pollen tar
   * kolonin ur drift utan att lämna ett spår någon utifrån kan läsa. Med `?debug=1` skrivs
   * det sista felet på <html> bredvid diagnosen, så det går att FRÅGA sidan vad som brast.
   */
  const felen = []
  const notera = (vad) => {
    felen.push(String(vad).slice(0, 300))
    document.documentElement.dataset.roostieFel = JSON.stringify(felen.slice(-5))
  }
  window.addEventListener('error', (e) => notera(e.error?.stack || e.message))
  window.addEventListener('unhandledrejection', (e) => notera(e.reason?.stack || e.reason))
  // Också som ett attribut på <html>: ett verktyg som granskar sidan utifrån delar DOM med
  // den, men inte `window` — och redovisningen är värdelös om den bara går att läsa inifrån.
  window.__roostieRig = rig
  setInterval(() => {
    try {
      // Tidsstämplad: Chrome strypar timers i en bakgrundsflik, så en diagnos kan vara en
      // minut gammal utan att det syns. En avläsning som inte kan säga hur gammal den är
      // ljuger lika gärna som en som har fel siffror.
      const rund = (v) => Math.round(v * 10) / 10
      document.documentElement.dataset.roostie = JSON.stringify({
        nar: Date.now(),
        // Kameran med i redovisningen. Trädet kan bara granskas utifrån genom det här
        // attributet — ett tillägg som körs i webbläsaren delar DOM med sidan men inte
        // `window`, och en bild som ser fel ut säger inte VARFÖR den gör det.
        kamera: {
          pos: [rund(engine.camera.position.x), rund(engine.camera.position.y), rund(engine.camera.position.z)],
          mal: [rund(rig.target.x), rund(rig.target.y), rund(rig.target.z)],
          avstand: rund(rig.distance),
          azimut: rund(rig.azimuth),
          polar: rund(rig.polar),
          fov: engine.camera.fov,
          bredd: rund(engine.camera.aspect),
          scen: Boolean(rig.scen),
          onskat: [rund(rig.desiredTarget.x), rund(rig.desiredTarget.y), rund(rig.desiredTarget.z), rund(rig.desiredDistance)],
        },
        stall: { ...stallLogg },
        ...colony.diagnos(),
      })
    } catch {
      // En diagnos som kraschar får inte ta sidan med sig.
    }
  }, 1000)
}

/**
 * Vad inställningen av överblicken gjorde, senast.
 *
 * Står i diagnosen på <html> eftersom trädet bara går att granska utifrån: kameran stod
 * fel på köksskärmen och rätt i utvecklingsmiljön, och en bild kan inte säga varför.
 */
const stallLogg = { varv: 0, sist: 'har inte körts' }
let state = { archived: [], archivedAt: {}, opened: [], plots: {}, seen: {}, hiddenProjects: [], viewedAt: {} }
let threads = []
/** Last legend built for the bottom bar, kept so the open zone's chip can light up between polls. */
let legendProjects = []
/** The zone layout as last written to the colony file, so an unchanged map is not re-saved. */
let lastLayout = ''
let selectedId = null
/** Which zone's sidebar is open. A repo, not a thread — they outlive the threads on them. */
let selectedProject = null
let hoverId = null
let statusCursor = 0
let pendingSave = 0
const hoverGround = new THREE.Vector3()

// ── actions the HUD can trigger ────────────────────────────────────────────────────────

const actions = {
  resetView: () => rig.resetView(),

  screenshot: () => {
    // Render one more frame, then read the buffer before the compositor clears it — the
    // alternative is preserveDrawingBuffer, which costs a copy on every single frame.
    engine.renderFrame()
    const url = engine.canvas.toDataURL('image/png')
    const a = document.createElement('a')
    a.href = url
    a.download = `bot-crossing-${colony.planet.id}-${stamp()}.png`
    a.click()
    hud.toast('Screenshot saved')
  },

  /** Google Earth's auto-rotate: a slow sweep around whatever is centred. */
  toggleOrbit: () => {
    const on = rig.toggleOrbit()
    hud.hint(on ? 'Orbit mode on — drag or press O to stop' : 'Orbit mode off')
    return on
  },

  cyclePlanet: () => {
    const ids = Object.keys(PLANETS)
    const next = ids[(ids.indexOf(settings.get('planet')) + 1) % ids.length]
    settings.set('planet', next)
    hud.hint(`${PLANETS[next].name} — ${PLANETS[next].blurb}`)
  },

  cycleTime: () => {
    settings.set('autoTime', false)
    settings.set('clockTime', false)
    const current = settings.get('timeOfDay')
    // Step to the next named time *after* the current one, wrapping at midnight.
    const next = TIMES.find((t) => t.value > current + 0.005) || TIMES[0]
    settings.set('timeOfDay', next.value)
    hud.hint(next.label)
  },

  /** Fly to the next astronaut in a given state, cycling through them on repeat presses. */
  focusStatus: (status) => {
    const key = status === 'agents' ? null : status
    const pool = colony.astronauts.agents.filter((a) => (key ? a.status === key : true))
    if (!pool.length) {
      hud.hint(key ? `Ingen ${(STATUS_LABEL[key] || key).toLowerCase()} just nu` : 'Inga trådar på ytan')
      return
    }
    pool.sort((a, b) => a.id.localeCompare(b.id))
    const agent = pool[statusCursor++ % pool.length]
    select(agent.id, { fly: true })
  },

  focusProject: (name) => {
    const plot = colony.plots.get(name)
    if (!plot) return
    rig.focus(plot.middle || plot.center, { distance: 30 })
  },

  /** The legend, and anything else that means "show me this repo". */
  pickProject: (name) => selectProject(name, { fly: true }),

  /** Back out of one repo to the list of all of them. The panel itself never leaves. */
  closeProject: () => {
    selectedProject = null
    select(null, {})
    syncProject()
  },

  select: (id) => select(id, {}),

  focusThread: (id) => select(id, { fly: true }),

  /**
   * A new thread in this repo. The desktop app opens an empty session with the folder as
   * its workspace — nothing here is resumed, and nothing is written to disk.
   */
  newConversation: async () => {
    const name = selectedProject
    const folder = name && pathForProject(name)
    if (!folder) {
      hud.toast('No folder on disk for that project', 'err')
      return
    }
    try {
      const harness = harnessForProject(name)
      await newSession(folder, harness)
      hud.toast(`New thread in ${name} — opening ${harnessLabel(harness)}`)
      // It lands as an astronaut walking down the ramp, once it has a record to scan.
      setTimeout(poll, 6000)
    } catch (err) {
      hud.toast(err.message || 'Could not start a thread there', 'err')
    }
  },

  revealProject: async () => {
    const folder = selectedProject && pathForProject(selectedProject)
    if (!folder) return
    try {
      await revealFolder(folder)
    } catch (err) {
      hud.toast(err.message || 'Could not open that folder', 'err')
    }
  },

  /**
   * Klick i trädets karta: kameran flyger till utsikten eller till trådens bo.
   *
   * Utsikterna bär sin egen lutning — att titta UPP i en krona är en annan kamera än att
   * titta ner på en plätt, och det är den skillnaden som gjorde trädet obegripligt att
   * navigera i första versionen.
   */
  flygTill: (namn) => {
    const v = colony.flygTill(namn)
    if (!v) return
    rig.focus(v.punkt, { distance: v.avstand, polar: v.lutning, azimuth: v.azimut })
  },

  /**
   * Klick på en agent i panelen: kameran far ut till maskinen på dess gård.
   *
   * Parken ligger utanför plätterna och fyrtioen maskiner ser likadana ut på håll — att leta
   * upp `nexus-screentime` för hand är inte rimligt. Finns inte maskinen i parken sägs det
   * rakt ut i stället för att kameran far till origo.
   */
  /**
   * Filips svar från kolonin (Lednings beslut rad 1382 — kolonin blir hans kommunikationsyta).
   *
   * Tavlan cachas i tjugo sekunder på servern, och skickaSvar nollar den cachen, så nästa
   * poll visar raden. Vi pollar därför direkt i stället för att vänta ut intervallet: en
   * skärm som inte visar det man just skrev känns trasig även när raden ligger rätt.
   */
  skickaSvar: async (trad, text) => {
    const svar = await sendSvar(trad, text)
    if (svar?.ok) poll()
    else if (svar?.fel) hud.toast(svar.fel, 'err')
    return svar
  },

  pickMaskin: (namn) => {
    const punkt = colony.maskinPlats(namn)
    if (!punkt) {
      hud.toast(`${namn} står inte i parken just nu`, 'err')
      return
    }
    rig.focus(punkt, { distance: 13 })
  },

  /**
   * Stop a thread asking for you, without touching it.
   *
   * `unread` comes from the harness, and the harness only counts a thread as read when it is
   * focused *in its own app*. Answer one in a terminal, or read it over somebody's shoulder,
   * and it keeps its hand up forever. Marking it viewed here records when you looked; the
   * moment the thread does something newer than that it goes back to waving, which is the
   * behaviour you actually want and the reason this is a timestamp rather than a flag.
   */
  markViewed: () => {
    const thread = threads.find((t) => t.id === selectedId)
    if (!thread) return
    state.viewedAt = { ...(state.viewedAt || {}), [thread.id]: Date.now() }
    queueSave()
    applyThreads(threads)
    hud.toast(`Marked ${thread.title.slice(0, 40)} as viewed`)
  },

  hideProject: () => {
    const name = selectedProject
    if (!name) return
    state.hiddenProjects = hideProject(state.hiddenProjects || [], name)
    queueSave()
    // If the open thread belonged to the repo that just left, nothing is selected any more.
    if (selectedId) {
      const thread = threads.find((t) => t.id === selectedId)
      if (thread?.project === name) select(null, {})
    }
    selectedProject = null
    applyThreads(threads)
    hud.toast(`Hidden ${name} — still in your harness, gone from the colony`)
  },

  unhideProject: (name) => {
    if (!name) return
    state.hiddenProjects = unhideProject(state.hiddenProjects || [], name)
    queueSave()
    applyThreads(threads)
    hud.toast(`Showing ${name} again`)
  },

  copyProjectPath: async () => {
    const folder = selectedProject && pathForProject(selectedProject)
    if (!folder) return
    try {
      await navigator.clipboard.writeText(folder)
      hud.toast('Path copied')
    } catch {
      // The async clipboard needs a permission this page does not always have — inside an
      // embedded preview, say. The old selection-based copy has no such gate.
      const copied = copyFallback(folder)
      hud.toast(copied ? 'Path copied' : 'Could not reach the clipboard', copied ? '' : 'err')
    }
  },

  openThread: async () => {
    const thread = threads.find((t) => t.id === selectedId)
    if (!thread) return
    try {
      await openThread(thread)
      colony.astronauts.celebrate(thread.id)
      hud.toast(`Opened in ${thread.harnessName || 'your harness'}`)
      // Opening is the thing that makes a thread no longer unread, so refresh shortly after.
      setTimeout(poll, 1800)
    } catch (err) {
      hud.toast(err.message || 'Could not open that thread', 'err')
    }
  },

  // Archiving is the colony's own bookkeeping and nothing else: the thread leaves the map and
  // the astronaut walks back to the ship. The harness's own records are never touched — see
  // `reconcileArchived` in server/api.mjs for why that stopped being worth doing.
  archiveThread: () => {
    const thread = threads.find((t) => t.id === selectedId)
    if (!thread) return
    const foldedBefore = new Set(colony.dormantProjects || [])
    state.archived = [...new Set([...state.archived, thread.id])]
    state.archivedAt = { ...state.archivedAt, [thread.id]: Date.now() }
    queueSave()
    select(null, {})
    applyThreads(threads)
    // Retiring the last thread anybody has touched in a repo makes every thread left in it
    // dormant, and the whole zone folds away — sixty astronauts can leave the map on one
    // click. That is the setting working, but silently it reads as the colony breaking, so
    // it says which repo went and why.
    const folded = [...(colony.dormantProjects || [])].filter((n) => !foldedBefore.has(n))
    hud.toast(
      folded.length
        ? `Archived — ${folded.join(', ')} ${folded.length === 1 ? 'is' : 'are'} all quiet now, folded off the map`
        : 'Archived — heading home'
    )
    colony.ship.ping()
  },

  uiVisibility: (visible) => colony.setUiVisible(visible),

  // The card's bar is about the *thread*, not about how much of its building has risen —
  // those were the same number while construction was drawn by burying the structure.
  progressFor: (id) => {
    const thread = threads.find((t) => t.id === id)
    return thread ? transcriptProgress(thread) : 0
  },
}

const hud = new Hud(app, settings, actions)
const tavelflode = monteraTavelflode(app, { kiosk: new URLSearchParams(location.search).get('kiosk') === '1' })
// Skylten över varje Roost-astronaut + gruppmarkeringarna (rad 1814).
const skyltlager = new Skyltlager(app, () => ({
  agenter: colony.astronauts.agents,
  tradar: colony.threads,
  kamera: engine.camera,
  vy: engine.viewport,
  pausade: { has: (id) => Boolean(hud.actions.arPausad?.(id)) },
}))
// Passtyrning (rad 1882): knapparna på trådkortet. Pausa växlar mot Återuppta efter varje tryck.
{
  const pausade = new Set()
  let natt = false
  hud.actions.arPausad = (id) => pausade.has(String(id).replace(/^roost-loggbok:/, ''))
  hud.actions.kiosk = new URLSearchParams(location.search).get('kiosk') === '1'
  hud.actions.gorSjalv = (typ, k) => {
    if (k.id == null) return hud.toast('Raden saknar id — kan inte kvitteras', 'err')
    const nytt = typ === 'klart' ? markeraKlart(gsLagrat(), k.id) : markeraSenare(gsLagrat(), k.id)
    try { localStorage.setItem('roostie.gorsjalv', JSON.stringify(nytt)) } catch {}
    visaGorSjalv()
    if (typ === 'klart') hud.actions.skickaSvar?.('ledning', `Gör själv klart (rad ${k.id}): ${k.titel}`)
    else hud.toast('Påminner i morgon 08:00')
  }
  hud.actions.hamtaKo = (trad) => fetchKo(trad, hud.actions.kiosk).catch(() => null)
  hud.actions.styrPass = async (knapp) => {
    const trad = hud.selected?.thread?.id?.replace(/^roost-loggbok:/, '')
    if (!trad) return
    let typ = knapp
    let varde = null
    if (knapp === 'pausa' && pausade.has(trad)) typ = 'aterupptag'
    if (knapp === 'nattlage') varde = natt ? 'av' : 'pa'
    if (knapp === 'budget') {
      const nu = budgetFor(await fetchPassBudget().catch(() => null), trad)
      const n = await visaBudgetDialog(app, trad, nu)
      if (n == null) return
      varde = String(n)
    }
    try {
      await styrPass(trad, typ, varde)
      if (knapp === 'pausa') pausade[typ === 'pausa' ? 'add' : 'delete'](trad)
      if (knapp === 'nattlage') natt = !natt
      const text = {
        starta: `${trad} startar inom 5 minuter`,
        pausa: `${trad} pausad`,
        aterupptag: `${trad} återupptas`,
        budget: `${trad}: ${varde} pass per dag`,
        nattlage: `Nattläge ${natt ? 'på' : 'av'}`,
      }[typ]
      hud.toast(text)
      if (knapp === 'pausa') hud.$('#btn-pass-pausa').textContent = typ === 'pausa' ? 'Återuppta' : 'Pausa'
    } catch (err) {
      hud.toast(`Gick inte: ${err.message}`)
    }
  }
}
// Rundtur första gången + teckenförklaring (rad 1813). Köksskärmen startar ingen rundtur själv.
const forklaring = new Forklaring(app, globalThis.localStorage, {
  kiosk: new URLSearchParams(location.search).get('kiosk') === '1',
})
hud.actions.visaRundtur = () => forklaring.starta()
// The sidebar is permanent, so the card beside an astronaut has a wall to stay clear of.
const sideWidth = () => (window.innerWidth <= 820 ? 0 : 334)
hud.setSideWidth(sideWidth())
window.addEventListener('resize', () => hud.setSideWidth(sideWidth()))

// ── selection ─────────────────────────────────────────────────────────────────────────

function select(id, { fly = false } = {}) {
  selectedId = id
  const agent = id ? colony.agentFor(id) : null
  if (!agent) {
    selectedId = null
    colony.astronauts.setSelected(null)
    hud.setSelection(null, null)
    syncProject()
    return
  }
  colony.astronauts.setSelected(agent)
  const thread = threads.find((t) => t.id === id) || agent.thread
  hud.setSelection(agent, thread)
  // Picking somebody is also picking the zone they are standing on: the sidebar follows.
  if (thread?.project && colony.plots.has(thread.project)) selectedProject = thread.project
  syncProject()
  if (fly) {
    rig.focus(new THREE.Vector3(agent.pos.x, 0, agent.pos.z), { distance: Math.min(rig.desiredDistance, 26) })
  }
}

/** Open a zone's sidebar. Any selected astronaut from a different zone lets go. */
function selectProject(name, { fly = false } = {}) {
  if (!name || !colony.plots.has(name)) return
  selectedProject = name
  const current = threads.find((t) => t.id === selectedId)
  if (current && current.project !== name) select(null, {})
  else syncProject()
  if (fly) actions.focusProject(name)
}

/**
 * The repo folder behind a zone. Plots are keyed by the folder's *name*, which is all the
 * colony needs to draw one — the path itself lives on the threads, so it is read back off
 * them, taking the most common answer if two checkouts somehow share a basename.
 */
/** The human name for a harness id — every thread already carries its own. */
function harnessLabel(id) {
  for (const thread of colony.threads.values()) {
    if (thread.harness === id && thread.harnessName) return thread.harnessName
  }
  return 'your harness'
}

/**
 * Which harness a project's threads belong to, picked the same way its path is: the most
 * common answer among the threads standing there. A repo worked on from two harnesses gets
 * a new thread in whichever one it is mostly used from.
 */
function harnessForProject(name) {
  const counts = new Map()
  for (const thread of colony.threads.values()) {
    if (thread.project !== name || !thread.harness) continue
    counts.set(thread.harness, (counts.get(thread.harness) ?? 0) + 1)
  }
  let best = ''
  let bestCount = 0
  for (const [id, n] of counts) {
    if (n <= bestCount) continue
    best = id
    bestCount = n
  }
  return best
}

function pathForProject(name) {
  const counts = new Map()
  for (const thread of colony.threads.values()) {
    if (thread.project !== name) continue
    const dir = thread.projectPath || thread.cwd
    if (!dir) continue
    counts.set(dir, (counts.get(dir) ?? 0) + 1)
  }
  let best = ''
  let bestCount = 0
  for (const [dir, n] of counts) {
    if (n <= bestCount) continue
    best = dir
    bestCount = n
  }
  return best
}

/** Push the open zone's current contents at the sidebar. Closes it if the zone is gone. */
function syncProject() {
  const hidden = hiddenCatalog(state.hiddenProjects || [], threads)
  // Folded-away repos are listed alongside the ones you hid by hand. Same principle: nothing
  // leaves the map without somewhere on screen saying where it went.
  const folded = hiddenCatalog([...(colony.dormantProjects || [])], threads)
  const plot = selectedProject ? colony.plots.get(selectedProject) : null
  if (!plot) {
    selectedProject = null
    hud.setProject(null)
    hud.setLegend(legendProjects, null, hidden, folded)
    return
  }
  const now = Date.now()
  const list = [...colony.threads.values()]
    .filter((thread) => thread.project === plot.name)
    .map((thread) => ({
      id: thread.id,
      title: thread.title,
      worktree: thread.worktree,
      lastActivityAt: thread.lastActivityAt,
      status: statusFor(thread, now),
    }))
    // Whoever wants something first, then most recently touched — the same order of
    // importance the badges use above their heads.
    .sort((a, b) => {
      const rank = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
      return rank || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
    })

  hud.setProject({
    name: plot.name,
    accent: plot.accent,
    path: pathForProject(plot.name),
    threads: list,
    selectedId,
  })
  // The legend is the same selection seen from the bottom of the screen: keep it in step
  // here rather than only on the next poll.
  hud.setLegend(legendProjects, selectedProject, hidden, folded)
}

// ── pointer ───────────────────────────────────────────────────────────────────────────

/**
 * Where an astronaut is on screen, in CSS pixels, or null if it is behind the camera.
 *
 * Measured off the engine's own viewport rather than the canvas's bounding rect: this runs
 * every frame for the selected agent, and a layout read per frame to learn a number that
 * only changes on resize is the kind of thing that quietly costs a HUD its smoothness.
 */
const cardAnchor = new THREE.Vector3()
function screenOf(agent) {
  cardAnchor.set(agent.pos.x, agent.pos.y + 0.95, agent.pos.z).project(engine.camera)
  if (cardAnchor.z > 1) return null
  const { w, h } = engine.viewport
  return { x: (cardAnchor.x * 0.5 + 0.5) * w, y: (-cardAnchor.y * 0.5 + 0.5) * h }
}

function ndc(e) {
  const rect = engine.canvas.getBoundingClientRect()
  return {
    x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
    y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
    aspect: rect.width / rect.height,
  }
}

engine.canvas.addEventListener('pointermove', (e) => {
  // Mid-drag the cursor is the grab hand and nothing else: running a pick every move event
  // while the world is being dragged would flicker the hover ring across the whole colony.
  if (rig.interacting) {
    engine.canvas.style.cursor = rig._mode === 'orbit' ? 'move' : 'grabbing'
    return
  }
  const p = ndc(e)
  const agent = colony.pick(p.x, p.y, p.aspect)
  hoverId = agent?.id ?? null
  // Hover-ringen hör astronauterna till och ligger på marken. I trädet finns varken ring
  // eller mark, så en träff utan `pos` får inte skickas dit.
  colony.astronauts.setHover(agent?.pos ? agent : null)
  // Pointing at a quiet plot is what makes its name appear.
  const plot = plotUnder(e, p)
  colony.setHoveredPlot(plot)
  engine.canvas.style.cursor = agent || plot ? 'pointer' : 'grab'
})

/**
 * The zone under the cursor: its name plate first, then the deck itself. The plate is
 * hit-tested whether or not it is currently faded in — pointing at where a quiet project's
 * name would be is exactly what makes it appear.
 */
function plotUnder(e, p) {
  const label = colony.pickLabel(p.x, p.y)
  if (label) return label
  const ground = rig.groundPoint(e.clientX, e.clientY, hoverGround)
  return ground ? colony.plotAt(ground.x, ground.z) : null
}

// Pressing on an astronaut used to suppress the camera, on the theory that grabbing one
// should not also drag the world out from under it. But nothing is draggable *about* an
// astronaut — a press is only ever the start of a selection or the start of a pan — so all
// that suppression did was make the ground refuse to move whenever a drag happened to begin
// on top of somebody. Selection is decided on release instead, where `wasClick` already
// distinguishes a click from a drag.
engine.canvas.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !rig.wasClick) return
  const p = ndc(e)
  const agent = colony.pick(p.x, p.y, p.aspect)
  if (agent) {
    select(agent.id, {})
    return
  }
  // Nobody there: a zone's deck or its name plate opens that repo's sidebar instead, and
  // bare ground puts everything down.
  const plot = plotUnder(e, p)
  if (plot) selectProject(plot.name, {})
  else {
    select(null, {})
    actions.closeProject()
  }
})

engine.canvas.addEventListener('pointerleave', () => {
  hoverId = null
  colony.astronauts.setHover(null)
  colony.setHoveredPlot(null)
})

// ── keyboard ──────────────────────────────────────────────────────────────────────────

window.addEventListener('keydown', (e) => {
  // Never steal keys from a field the user is actually typing in.
  const t = e.target
  if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return

  // ⌘\ (⌃\ elsewhere) dismisses the chrome, the same as H — the shortcut every editor
  // uses for its sidebar, and the one hand that is already on the keyboard.
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
    e.preventDefault()
    hud.toggleUi()
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return

  switch (e.key) {
    case 'h':
    case 'H':
      hud.toggleUi()
      break
    case 's':
    case 'S':
      hud.toggleSettings()
      break
    case 'n':
    case 'N':
      actions.focusStatus('waiting')
      break
    case 'p':
    case 'P':
      actions.screenshot()
      break
    case 'l':
    case 'L':
      actions.cycleTime()
      break
    case 'o':
    case 'O':
      hud.setOrbit(actions.toggleOrbit())
      break
    case 'Tab':
      e.preventDefault()
      actions.cyclePlanet()
      break
    case '0':
      actions.resetView()
      hud.setOrbit(false)
      break
    case 'Enter':
      if (selectedId) actions.openThread()
      break
    case 'a':
    case 'A':
      if (selectedId) actions.archiveThread()
      break
    case 'v':
    case 'V':
      if (selectedId) actions.markViewed()
      break
    case 'c':
    case 'C':
      if (selectedProject) actions.newConversation()
      break
    case '?':
      hud.toggleHelp()
      break
    // Arrow keys nudge the view and +/- zoom, the same as Earth's keyboard.
    case 'ArrowUp':
    case 'ArrowDown':
    case 'ArrowLeft':
    case 'ArrowRight': {
      e.preventDefault()
      const step = rig.distance * 0.09
      const forward = new THREE.Vector3(Math.sin(rig.azimuth), 0, Math.cos(rig.azimuth))
      const right = new THREE.Vector3(forward.z, 0, -forward.x)
      if (e.key === 'ArrowUp') rig.desiredTarget.addScaledVector(forward, -step)
      if (e.key === 'ArrowDown') rig.desiredTarget.addScaledVector(forward, step)
      if (e.key === 'ArrowLeft') rig.desiredTarget.addScaledVector(right, -step)
      if (e.key === 'ArrowRight') rig.desiredTarget.addScaledVector(right, step)
      rig._clampTarget()
      rig.idleFor = 0
      break
    }
    case '+':
    case '=':
      rig.desiredDistance = Math.max(4, rig.desiredDistance * 0.82)
      break
    case '-':
    case '_':
      rig.desiredDistance = Math.min(150, rig.desiredDistance * 1.22)
      break
    // One step at a time, outward: the thread, then the zone it belongs to.
    case 'Escape':
      if (document.querySelector('.help.open')) hud.toggleHelp(false)
      else if (selectedId) select(null, {})
      else if (selectedProject) actions.closeProject()
      break
  }
})

// ── data ──────────────────────────────────────────────────────────────────────────────

/** Trädets karta in i panelen. Anropas när världen byts och när trådarna ändrats. */
function hudTrad() {
  if (colony.varld !== 'trad') return
  hud.setTrad(colony.tradpunkter())
}

function applyThreads(list) {
  // A thread you have said you looked at stops counting as unread until it moves on again.
  // Done here rather than in `statusFor` so the card, the badge and the astronaut all agree.
  const viewed = state.viewedAt || {}
  threads = list.map((t) => {
    const at = viewed[t.id]
    return at && t.lastActivityAt <= at ? { ...t, unread: false } : t
  })
  list = threads
  const archivedSet = new Set(state.archived)
  const hiddenSet = new Set(state.hiddenProjects || [])

  // Which threads the colony has met before. Walking out of the ship is meant to *mean*
  // something — a thread that just appeared — and without this every reload staged a
  // hundred-astronaut entrance, which piled up at the ramp and read as a bug because it was
  // one. A thread already on the books is simply already outside.
  const known = new Set(Object.keys(state.seen || {}))
  let firstSeen = false
  for (const t of list) {
    if (state.seen?.[t.id]) continue
    state.seen = { ...(state.seen || {}), [t.id]: Date.now() }
    firstSeen = true
  }
  if (firstSeen) queueSave()

  const stats = colony.setThreads(list, archivedSet, hiddenSet, known)
  hud.setStats(stats)

  legendProjects = colony.plotOrder
    .map((plot) => ({
      name: plot.name,
      accent: plot.accent,
      count: list.filter((t) => !t.archived && !archivedSet.has(t.id) && t.project === plot.name).length,
      urgent: colony.urgentPlots?.has(plot.id) ?? false,
    }))
    .sort((a, b) => b.count - a.count)

  // Keep the card honest if the thread it is showing changed underneath it.
  if (selectedId) {
    const still = colony.agentFor(selectedId)
    if (still) hud.setSelection(still, list.find((t) => t.id === selectedId) || still.thread)
    else select(null, {})
  }
  // Which also repaints the legend, so the open zone's chip is lit by the same pass.
  syncProject()

  // Zones only move when their own footprint changes, and when one does the colony file
  // learns about it — so the map you built up a memory of survives a reload.
  const layout = colony.layoutForSave()
  const signature = JSON.stringify(layout)
  if (signature !== lastLayout) {
    lastLayout = signature
    state.plots = layout
    queueSave()
  }
}

let polling = false
async function poll() {
  if (polling) return
  polling = true
  try {
    const res = await fetchThreads()
    applyThreads(res.threads || [])
    hudTrad()
    hud.removeBoot()
    // Billboarden och maskinparken hämtas i samma varv, men får inte kunna fälla pollen:
    // astronauterna är det viktiga, de två andra är utsikt.
    fetchTavlan()
      .then((t) => { colony.setTavla(t); visaGorSjalv(t); tavelflode.uppdatera(t) })
      // Tavlan får inte fälla astronauterna, men ett tomt catch är hur något kan vara trasigt
      // i timmar utan att någon vet. Felet loggas, och syns i felfällan med ?debug=1.
      .catch((e) => console.error('[roostie] tavlan:', e))
    fetchMaskiner()
      .then((m) => {
        const lista = m.maskiner || []
        colony.setMaskiner(lista)
        // Samma lista i panelen, med jobbtexten påhängd: listan svarar på vem agenten är,
        // gården på hur den mår.
        hud.setMaskiner(
          lista.map((x) => ({ ...x, jobb: JOBB[x.namn] || '' })),
          FALTLISTA
        )
      })
      .catch((e) => console.error('[roostie] maskiner:', e))
    fetchPuls()
      .then((p) => colony.setPuls(p))
      .catch((e) => console.error('[roostie] puls:', e))
  } catch (err) {
    hud.toast(err.message || 'Could not reach the thread scanner', 'err')
    hud.removeBoot()
  } finally {
    polling = false
  }
}

/** Gör själv-korten: kvittering och "senare" bor i webbläsaren (localStorage), inte på tavlan. */
let gsTavla = null
const gsLagrat = () => { try { return JSON.parse(localStorage.getItem('roostie.gorsjalv') || '{}') } catch { return {} } }
function visaGorSjalv(t = gsTavla) {
  gsTavla = t
  hud.visaGorSjalv(medFokus(t?.filip, gsLagrat(), radFranUrl(location.search)))
}

function queueSave() {
  clearTimeout(pendingSave)
  pendingSave = setTimeout(async () => {
    try {
      // Adopt whatever comes back: unchanged when the save was clean, and the merged colony when
      // another tab had written since this one loaded. Dropping it would leave this page
      // asserting a picture the file has already moved past, and the next save would fight.
      state = await saveState(state)
    } catch {
      /* the colony still runs; only the archive list is at risk, and it retries next time */
    }
  }, 500)
}

async function boot() {
  // The model kit and the crew rig both have to be in hand before the first roster arrives:
  // buildings and the ground scatter are assembled out of the kit synchronously the moment
  // a thread shows up, and the crew's body mesh is built from the rig. Fetched alongside
  // the saved state rather than after it, since none of them waits on the others.
  const settle = (p) => p.then(() => null, (err) => err)
  const [, kitError, crewError] = await Promise.all([
    fetchState()
      .then((s) => {
        state = s
        // Before the first roster: zones come back to the ground they were on last time.
        colony.restoreLayout(state.plots)
        // And the settings, but only for a browser that has none of its own — an explicit
        // choice made here always outranks the file.
        if (!hasStoredSettings() && state.settings) settings.applyAll(state.settings)
      })
      .catch(() => {
        /* first run, or the file is gone — an empty colony state is a valid one */
      }),
    settle(loadKit()),
    settle(loadCrew()),
  ])
  if (kitError || crewError) {
    hud.toast('Could not load the model assets — run `npm run assets`', 'err')
    console.error(kitError || crewError)
  }
  colony.astronauts.setRig(crewRig())
  if (!kitError) colony.onAssetsReady()

  await poll()
  setInterval(poll, POLL_MS)
  window.addEventListener('focus', poll)
  // A tab that was hidden for an hour should catch up the moment it comes back.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll()
  })

  /**
   * Köksläge: `?kiosk=1`.
   *
   * Skärmen i köket har ingen som klickar. Den ska visa kolonin, inte en meny — så HUD:en
   * går ner och kameran går i bana av sig själv. Allt annat fungerar som vanligt: trycker
   * någon H eller O tar de över, och en omladdning ger köksläget tillbaka.
   *
   * Ingen hjälpruta heller: den lägger sig över hela bilden och ingen är där för att stänga
   * den. Den räknas som sedd, så en människa som öppnar samma URL slipper den också.
   */
  /**
   * `?varld=trad` — Roostie 2.0, trädet.
   *
   * Lednings rad 224: 1.0 ska stå kvar körande tills 2.0 är godkänd. En flagga är det enda
   * ärliga sättet att hålla båda vid liv i samma container — samma trådar, samma adapter,
   * samma HUD, andra värld. Utan flaggan är kolonin exakt som den var.
   */
  if (new URLSearchParams(location.search).get('varld') === 'trad') {
    colony.setVarld('trad')
    /**
     * Kameraburen. Måtten kommer ur scenen i `tradet.js`: barkväggen står på z=55, bona
     * ligger mellan z=88 och z=105, och överblicken står på z=158. Burens uppgift är att
     * inget drag och ingen scroll ska kunna ta bilden dit det inte finns något att se.
     */
    rig.setScen({
      bredd: 58,
      hojdMin: -16,
      hojdMax: 46,
      djupMin: 60,
      djupMax: 112,
      azimut: 0.42,
      polarMin: 1.12,
      polarMax: 1.96,
      avstandMin: 14,
      // Taket är satt av det smalaste synfältet som ska fungera: trettioåtta grader kräver
      // drygt hundratjugo enheters avstånd för samma bild som femtio ger på åttioåtta.
      avstandMax: 190,
    })
    hudTrad()

    /**
     * Första bilden är ÖVERBLICKEN: sju bon i en ram. Det var det Filip inte fick.
     *
     * Och den SÄTTS OM tills den sitter. På köksskärmen stod kameran kvar på kolonins
     * grundläge — mål (0,0,0), avstånd 62 — mitt inne i stammen, medan samma bygge stod
     * rätt i utvecklingsmiljön. Ett enda anrop vid start är ett anrop som kan tappas av
     * vad som helst som händer under de första sekunderna, och det går inte att se på
     * bilden att det hänt.
     *
     * Så vi kontrollerar i stället för att hoppas: om kameran fortfarande står mer än tio
     * enheter från utsikten flyttas den dit igen, fem gånger under de första sex
     * sekunderna. Rör användaren kameran slutar vi genast — det här ska ställa in en
     * startbild, inte ta ifrån någon kontrollen.
     */
    const stallIn = () => {
      stallLogg.varv += 1
      // En uttrycklig `?vy=` vinner över startbilden. Utan den här raden slog omställningen
      // tillbaka till överblicken fyra gånger under de första sex sekunderna, och `?vy=` såg
      // ut att vara trasig i trädet fast den gjorde precis vad den skulle.
      if (new URLSearchParams(location.search).get('vy')) {
        stallLogg.sist = 'en uttrycklig ?vy= vann'
        return true
      }
      if (rig.interacting) {
        stallLogg.sist = 'användaren höll i kameran'
        return true
      }
      let v = null
      try {
        v = colony.flygTill('överblick')
      } catch (e) {
        stallLogg.sist = 'flygTill kastade: ' + String(e && e.message).slice(0, 120)
        return true
      }
      if (!v) {
        stallLogg.sist = 'utsikten överblick saknas'
        return true
      }
      const nara = rig.desiredTarget.distanceTo(v.punkt) < 10 && Math.abs(rig.distance - v.avstand) < 8
      rig.focus(v.punkt, { distance: v.avstand, polar: v.lutning, azimuth: v.azimut })
      stallLogg.sist = `satte ${Math.round(v.avstand)} @ ${v.punkt.x},${v.punkt.y},${v.punkt.z} → önskat ${Math.round(rig.desiredDistance)}`
      return nara
    }
    stallIn()
    for (const ms of [400, 1200, 2600, 6000]) setTimeout(() => stallIn(), ms)
  }

  /**
   * `?vy=maskinparken` — kameran går direkt till en utsiktspunkt.
   *
   * Kolonin är stor nog att något kan vara byggt och ändå osynligt: rundturen hinner dit
   * efter några minuter, och den som ska titta på gårdarna vill inte vänta ut den. Namnen är
   * utsiktspunkternas egna: kolonin, loggboken, filips skylt, agenterna, maskinparken.
   */
  const onskadVy = new URLSearchParams(location.search).get('vy')
  if (onskadVy) {
    const gaTill = () => {
      const v = colony.utsiktspunkter().find((p) => p.namn === onskadVy.toLowerCase())
      // Lutning och vinkel med: i trädets bur avgör de lika mycket som avståndet, och utan
      // dem hamnade `?vy=` någonstans i närheten i stället för på utsikten.
      if (v) rig.focus(v.punkt, { distance: v.avstand, polar: v.lutning, azimuth: v.azimut })
      return Boolean(v)
    }
    // Gårdarna finns först när första pollen kommit hem, så vi försöker en gång till sedan.
    if (!gaTill()) setTimeout(gaTill, 4000)
  }

  if (new URLSearchParams(location.search).get('kiosk') === '1') {
    localStorage.setItem('botcrossing.seen-help', '1')
    hud.toggleUi(false)
    // Bansvepet hör kolonin till. I trädets bur gör det ingenting alls (det är avstängt där),
    // så att slå på det skulle bara ljuga i HUD:en om vad kameran gör.
    if (colony.varld !== 'trad') hud.setOrbit(actions.toggleOrbit())

    /**
     * Rundturen. Kolonin har vuxit förbi en enda kamerabana — billboarden står bakom skeppet,
     * gårdarna ligger utanför plätterna — så köksskärmen flyttar blicken en gång i minuten
     * och hinner runt hela kolonin på några minuter.
     *
     * Banan fortsätter mellan hållplatserna, så bilden står aldrig still.
     */
    /**
     * TRÄDETS KÖKSLÄGE — steg 5 av tavlans rad 224.
     *
     * Egen bana, av tre skäl som alla finns i `rundtur.js`: buren kräver lutning och vinkel,
     * sju bon är fler hållplatser än kolonin har platser, och helheten måste komma tillbaka
     * varannan gång. Driften håller bilden levande mellan hållplatserna i stället för
     * kolonins bansvep, som är avstängt i scenen.
     */
    if (colony.varld === 'trad') {
      hud.setOrbit(false)
      rig.setDrift(true)
      let bana = []
      let steg = 0
      const nastaStopp = () => {
        // Banan byggs om vid varje varv: trådar tillkommer, och den som senast skrev en rad
        // ska gå först i NÄSTA varv, inte mitt i det som redan rullar.
        if (steg >= bana.length) {
          bana = colony.tradrundtur()
          steg = 0
        }
        const stopp = bana[steg++]
        if (!stopp) return setTimeout(nastaStopp, 5000)
        rig.focus(stopp.punkt, { distance: stopp.avstand, polar: stopp.lutning, azimuth: stopp.azimut })
        rig.setDrift(true)
        return setTimeout(nastaStopp, halltid(stopp) * 1000)
      }
      setTimeout(nastaStopp, onskadVy ? 90000 : 8000)
      return
    }

    let vy = 0
    const turnera = () => {
      const punkter = colony.utsiktspunkter()
      if (!punkter.length) return
      const v = punkter[vy++ % punkter.length]
      rig.focus(v.punkt, { distance: v.avstand })
    }
    // Har någon bett om en bestämd vy får den stå kvar en stund innan rundturen tar över.
    setTimeout(turnera, onskadVy ? 90000 : 6000)
    setInterval(turnera, 45000)
    return
  }

  if (!localStorage.getItem('botcrossing.seen-help')) {
    // Rundturen tar första gången; den gamla hjälpen ska inte ligga ovanpå (rad 1813).
    if (forklaring.tur.hidden) hud.toggleHelp(true)
    localStorage.setItem('botcrossing.seen-help', '1')
  } else {
    hud.hint('Dra för att flytta · klicka på en tråd · H gömmer allt', 5200)
  }
}

// ── settings plumbing ─────────────────────────────────────────────────────────────────

settings.onChange((changed, scope) => {
  // Kept in the colony file as well as in this browser's own storage. `localStorage` is
  // per *origin*, so a dev server that comes back on a different port looks to the browser
  // like a different site and hands you factory settings — the file does not care.
  state.settings = { ...settings.values }
  queueSave()
  if (scope.render || changed.has('fov')) engine.applySettings()
  colony.onSettingsChanged(changed, scope)
  if (changed.has('showFps')) hud.syncSettings()
  // Folding dormant repos away changes which threads are on the map, so the colony has to be
  // rebuilt from the list rather than merely re-rendered.
  if (changed.has('hideDormant')) applyThreads(threads)
  if (changed.has('maxAgents')) applyThreads(threads)
})

// ── frame ─────────────────────────────────────────────────────────────────────────────

engine.add({
  update(dt, elapsed) {
    rig.update(dt)
    colony.update(dt, elapsed, rig.target)
    // Whatever the camera is orbiting is what should be in focus.
    engine.setFocusDistance(rig.distance)

    if (selectedId) {
      hud.updateAvatar(colony.astronauts.faceTexture.image)
      // A selected astronaut that walked off the roster should not keep a stale card open.
      const agent = colony.agentFor(selectedId)
      if (!agent) select(null, {})
      else hud.placeCard(screenOf(agent))
    }
    skyltlager.update(statusFor)
    hud.setFps(engine.perf, engine.viewport, `${colony.astronauts.visibleCount} crew · ${colony.particles.liveCount} bits`)
  },
})

engine.start()
boot()

// Handy for poking at the running colony from the console.
window.botCrossing = { engine, rig, colony, settings, hud, poll, get threads() { return threads } }

/** `execCommand('copy')` over a throwaway textarea — the copy that predates permissions. */
function copyFallback(text) {
  const el = document.createElement('textarea')
  el.value = text
  el.setAttribute('readonly', '')
  el.style.cssText = 'position:fixed;top:0;opacity:0;pointer-events:none'
  document.body.appendChild(el)
  el.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  el.remove()
  return ok
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
