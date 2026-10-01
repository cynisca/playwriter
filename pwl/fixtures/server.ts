import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import type http from 'node:http'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PAGES_DIR = join(__dirname, 'pages')

function buildApp(): Hono {
  const app = new Hono()
  // serveStatic resolves paths relative to cwd; pass a root relative to cwd.
  const root = relative(process.cwd(), PAGES_DIR) || '.'
  app.use(
    '/*',
    serveStatic({
      root,
      rewriteRequestPath: (path) => (path === '/' ? '/index.html' : path),
    }),
  )
  return app
}

export async function start({ port = 0 }: { port?: number } = {}): Promise<{
  url(fixtureFile: string): string
  stop(): Promise<void>
}> {
  const app = buildApp()
  const server = await new Promise<ReturnType<typeof serve>>((res) => {
    const s = serve({ fetch: app.fetch, port }, () => res(s))
  })
  const address = server.address() as AddressInfo | null
  if (!address) {
    throw new Error('Fixture server started without a listening address')
  }
  return {
    url(fixtureFile: string) {
      const clean = fixtureFile.replace(/^\/+/, '')
      return `http://localhost:${address.port}/${clean}`
    },
    stop() {
      return new Promise<void>((res, rej) => {
        server.close((error) => {
          if (error) {
            rej(error)
            return
          }
          res()
        })
        // Chrome keeps fixture HTTP connections alive. close() waits for those
        // sockets indefinitely, so terminate them after refusing new traffic.
        ;(server as http.Server).closeAllConnections()
      })
    },
  }
}

const isMain = import.meta.url === `file://${resolve(process.argv[1] ?? '')}`
if (isMain) {
  const app = buildApp()
  const port = 17345
  serve({ fetch: app.fetch, port })
  console.log(`fixtures server listening on http://localhost:${port}`)
}
