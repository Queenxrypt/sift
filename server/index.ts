/** Production server: the API plus the built frontend from dist/. */
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createApi } from './api.ts'
import { createApp } from './app.ts'

const DIST = resolve(import.meta.dirname, '../dist')
const PORT = Number(process.env.PORT ?? 3000)
const HOST = process.env.HOST ?? '127.0.0.1'
/** Hosts usually stop a server by force about ten seconds after asking. */
const SHUTDOWN_MS = 8000

if (!existsSync(resolve(DIST, 'index.html'))) {
  console.error('dist/ is missing. Run "npm run build" first.')
  process.exit(1)
}

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`)
const handleApi = createApi(undefined, { log })
const server = createServer(createApp(handleApi, DIST))

// Every known path handles its own errors. This keeps one that was missed from
// ending every scan on the server.
process.on('unhandledRejection', (error) => console.error('Unhandled rejection', error))

let stopping = false
async function stop(signal: string) {
  if (stopping) return
  stopping = true
  log(`server: ${signal}, stopping. Scans in progress are lost.`)
  setTimeout(() => process.exit(1), SHUTDOWN_MS).unref()
  const closed = new Promise((done) => server.close(done))
  server.closeIdleConnections()
  await handleApi.close()
  await closed
  log('server: stopped')
  process.exit(0)
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void stop(signal))

server.listen(PORT, HOST, () => log(`server: SIFT is running at http://${HOST}:${PORT}`))
