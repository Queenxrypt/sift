/** Production server: the API plus the built frontend from dist/. */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { createApi } from './api.ts'

const DIST = resolve(import.meta.dirname, '../dist')
const PORT = Number(process.env.PORT ?? 3000)
const HOST = process.env.HOST ?? '127.0.0.1'
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
}

const handleApi = createApi()

async function readStatic(rawUrl: string) {
  try {
    const { pathname } = new URL(rawUrl, 'http://localhost')
    const file = join(DIST, pathname === '/' ? 'index.html' : decodeURIComponent(pathname))
    if (!file.startsWith(DIST + sep)) return null
    return { type: TYPES[extname(file)] ?? 'application/octet-stream', body: await readFile(file) }
  } catch {
    return null
  }
}

createServer(async (req, res) => {
  try {
    if (await handleApi(req, res)) return
    const file = await readStatic(req.url ?? '/')
    res.writeHead(file ? 200 : 404, {
      'Content-Type': file?.type ?? 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(file?.body ?? 'Not found')
  } catch (error) {
    console.error(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
}).listen(PORT, HOST, () => {
  console.log(`SIFT is running at http://${HOST}:${PORT}`)
})
