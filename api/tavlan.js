import { tavlaRader } from '../server/harnesses/roost-loggbok.mjs'

/** GET /api/tavlan — senaste raderna från Roosts loggbok. Delar minne med /api/threads: en läsning av tavlan per 30 s (rad 22154). */
export default async function handler(req, res) {
  const antal = Number(req.query?.antal) || 40
  try {
    const rader = (await tavlaRader()).slice(0, antal)
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60')
    return res.status(200).json({ rader })
  } catch (err) {
    return res.status(502).json({ error: String(err?.message || err) })
  }
}
