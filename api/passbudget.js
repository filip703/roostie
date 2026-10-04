/** GET /api/passbudget?trad= — förbrukat och gräns per tråd ur roost.love/api/pass?budget=1 (rad 2573). Bara admin. */
function arAdmin(req, token) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)roost_admin_token=([^;]*)/)
  return Boolean(m && decodeURIComponent(m[1]) === token)
}

export default async function handler(req, res) {
  const token = process.env.ROOST_ADMIN_TOKEN
  if (!token) return res.status(500).json({ error: 'ROOST_ADMIN_TOKEN saknas' })
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET' })
  if (!arAdmin(req, token)) return res.status(401).json({ error: 'Bara inloggad admin' })
  const bas = (process.env.ROOST_PASS_URL || 'https://roost.love/api/pass').split('?')[0]
  try {
    const svar = await fetch(`${bas}?budget=1&token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(8000) })
    const data = await svar.json().catch(() => ({}))
    if (!svar.ok) return res.status(502).json({ error: data.error || `Passrutten svarade ${svar.status}` })
    return res.status(200).json({ ok: true, dag: data.dag, budget: data.budget || {} })
  } catch (err) {
    return res.status(502).json({ error: String(err?.message || err) })
  }
}
