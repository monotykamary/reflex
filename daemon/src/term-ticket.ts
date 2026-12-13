// Call only after the normal terminal authentication and origin checks.
// The relay can redeem a ticket once, for exactly the requested terminal.
const tickets = new Map<string, {params: string, until: number}>()

export function terminalTicket(req: Request, url: URL): Response | undefined {
  const id = req.headers.get('x-reflex-ticket')
  if (id !== null) {
    if (req.method !== 'GET' || req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, {status:403})
    }
    const entry = tickets.get(id)
    tickets.delete(id)
    if (!entry || entry.until <= Date.now()) return new Response(null, {status:403})
    url.search = entry.params
    return
  }
  if (req.method !== 'POST') return
  const endpoint = process.env.REFLEX_QUIC_URL
  if (!endpoint?.startsWith('https://') || !url.searchParams.get('pane')) return new Response(null,{status:204})
  if (!URL.canParse(endpoint)) return new Response(null,{status:204})
  if (tickets.size >= 512) return new Response(null,{status:429})
  const ticket = crypto.randomUUID()
  const params = new URLSearchParams()
  for (const name of ['pane','cols','rows','stream','codec']) {
    const value = url.searchParams.get(name)
    if (value !== null) params.set(name,value)
  }
  tickets.set(ticket, {params:params.toString(), until:Date.now()+15000})
  setTimeout(() => tickets.delete(ticket),15000).unref()
  return Response.json({ticket, endpoint:new URL('/term',endpoint).href},{headers:{'Cache-Control':'no-store'}})
}
