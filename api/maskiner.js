import { hamtaEnheter } from '../server/enheter.mjs'

/**
 * GET /api/maskiner — maskinparken.
 * Vercel når inte NUC:en, så containrarna saknas här. Barnens appar (rad 26376) läses ur
 * roost.love/api/roostie och står på sin egen gård; utan svar blir de okända, aldrig gröna.
 */
export default async function handler(req, res) {
  const maskiner = await hamtaEnheter()
  res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60')
  res.status(200).json({ maskiner, skriven: Date.now(), fel: '' })
}
