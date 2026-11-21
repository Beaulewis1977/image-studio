// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Where the companion server listens, and which Host names it answers.
//
// 127.0.0.1 only: `tailscale serve` reaches it there and publishes it over
// HTTPS to your tailnet; nothing else on the network can reach it. (Home
// Wi-Fi mode, which would listen on a LAN address, isn't in 0.6.0.)

export const LOOPBACK = '127.0.0.1'

/** Host header values the server answers (anything else gets 421: no DNS rebinding). */
export function allowedHosts(opts: {
  port: number
  tailscaleName?: string
  httpsPort?: number
}): Set<string> {
  const hosts = new Set<string>()
  const add = (h: string): void => {
    hosts.add(h.toLowerCase())
  }
  add(`${LOOPBACK}:${opts.port}`)
  add(`localhost:${opts.port}`)
  if (opts.tailscaleName) {
    const name = opts.tailscaleName.replace(/\.$/, '')
    const https = opts.httpsPort ?? 443
    add(https === 443 ? name : `${name}:${https}`)
    if (https === 443) add(`${name}:443`)
  }
  return hosts
}

/**
 * An Origin (sent with WebSocket upgrades and POSTs): it must be one of the
 * server's own hosts, so a page on any other site can't call it.
 */
export function originAllowed(origin: string | undefined, hosts: Set<string>): boolean {
  if (!origin) return false
  try {
    const u = new URL(origin)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    const port = u.port || (u.protocol === 'https:' ? '443' : '80')
    return hosts.has(u.host.toLowerCase()) || hosts.has(`${u.hostname.toLowerCase()}:${port}`)
  } catch {
    return false
  }
}
