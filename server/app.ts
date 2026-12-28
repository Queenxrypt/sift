import { readFile } from 'node:fs/promises'
import type { RequestListener } from 'node:http'
import { extname, join, sep } from 'node:path'
import type { createApi } from './api.ts'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
}

/** The page loads nothing from elsewhere, so everything else is refused. */
const HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(), payment=()',
}

async function readStatic(root: string, rawUrl: string) {
  try {
    const { pathname } = new URL(rawUrl, 'http://localhost')
    const file = join(root, pathname === '/' ? 'index.html' : decodeURIComponent(pathname))
    if (!file.startsWith(root + sep)) return null
    return {
      type: TYPES[extname(file)] ?? 'application/octet-stream',
      // Built files have a hash in their name, so a new build never reuses one.
      cache: pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      body: await readFile(file),
    }
  } catch {
    return null
  }
}

/** The API plus the built frontend, with security headers on every reply. */
export function createApp(handleApi: ReturnType<typeof createApi>, root: string): RequestListener {
  return async (req, res) => {
    try {
      for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value)
      if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000')
      if (await handleApi(req, res)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end()
        return
      }
      const file = await readStatic(root, req.url ?? '/')
      res.writeHead(file ? 200 : 404, {
        'Content-Type': file?.type ?? 'text/plain; charset=utf-8',
        'Cache-Control': file?.cache ?? 'no-store',
      })
      res.end(req.method === 'HEAD' ? undefined : (file?.body ?? 'Not found'))
    } catch (error) {
      console.error(error)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  }
}
