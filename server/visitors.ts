import type { IncomingMessage } from 'node:http'
import { BlockList, isIPv4 } from 'node:net'

const PRIVATE = new BlockList()
PRIVATE.addSubnet('127.0.0.0', 8)
PRIVATE.addSubnet('10.0.0.0', 8)
PRIVATE.addSubnet('172.16.0.0', 12)
PRIVATE.addSubnet('192.168.0.0', 16)
PRIVATE.addSubnet('100.64.0.0', 10)
PRIVATE.addAddress('::1', 'ipv6')
PRIVATE.addSubnet('fc00::', 7, 'ipv6')

/**
 * The visitor's address. A host's proxy connects from a private address and adds
 * the visitor's to the end of X-Forwarded-For. From anyone else the header could
 * be made up, so it is ignored.
 */
export function visitorOf(req: IncomingMessage): string {
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')
  if (peer && !PRIVATE.check(peer, isIPv4(peer) ? 'ipv4' : 'ipv6')) return peer
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim()
  return forwarded || peer
}

/** Limits how much one visitor can ask for in a rolling window. */
export function createVisitorLimit({ max = 120, windowMs = 10 * 60_000, now = Date.now } = {}) {
  const seen = new Map<string, number[]>()
  return (visitor: string): boolean => {
    const since = now() - windowMs
    if (seen.size > 5000) for (const [key, times] of seen) if (times.at(-1)! <= since) seen.delete(key)
    const recent = (seen.get(visitor) ?? []).filter((at) => at > since)
    const allowed = recent.length < max
    if (allowed) recent.push(now())
    seen.set(visitor, recent)
    return allowed
  }
}
