import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { createApi } from './server/api.ts'

/** Serves the same API handler inside the dev server, so one command runs both. */
function siftApi(): Plugin {
  return {
    name: 'sift-api',
    configureServer(server) {
      const handleApi = createApi(undefined, { log: (line) => server.config.logger.info(line, { timestamp: true }) })
      server.middlewares.use((req, res, next) => {
        handleApi(req, res).then((handled) => {
          if (!handled) next()
        }, next)
      })
    },
  }
}

export default defineConfig({ plugins: [react(), siftApi()] })
