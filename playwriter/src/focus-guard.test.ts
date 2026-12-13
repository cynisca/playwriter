import { execFileSync } from 'node:child_process'
import { describe, expect, test } from 'vitest'
import WebSocket from 'ws'
import { startPlayWriterCDPRelayServer } from './cdp-relay.js'
import type { CdpLogger } from './cdp-log.js'
import { isAllowFocusStealEnv, shouldSuppressFocusSteal } from './focus-guard.js'
import { EXTENSION_IDS } from './utils.js'

const noopCdpLogger: CdpLogger = {
  log() {},
  async flush() {},
  logFilePath: '',
}

function getOsascriptChildren(): string[] {
  if (process.platform === 'win32') {
    return []
  }
  const output = execFileSync('ps', ['-A', '-o', 'ppid=,pid=,comm='], { encoding: 'utf8' })
  return output
    .split('\n')
    .map((line) => {
      return line.trim().split(/\s+/)
    })
    .filter(([ppid, , comm]) => {
      return Number(ppid) === process.pid && (comm || '').includes('osascript')
    })
    .map(([, pid, comm]) => {
      return `${pid} ${comm}`
    })
}

function openSocket({ url, origin }: { url: string; origin?: string }): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, origin ? { headers: { origin } } : undefined)
    ws.once('open', () => {
      resolve(ws)
    })
    ws.once('error', reject)
  })
}

/**
 * Runs focus-stealing CDP commands through a real relay with a fake extension
 * and returns what the client got back plus which methods reached the extension.
 */
async function runThroughRelay({ port, allowFocusSteal }: { port: number; allowFocusSteal: boolean }) {
  const previousEnv = process.env.PLAYWRITER_ALLOW_FOCUS_STEAL
  if (allowFocusSteal) {
    process.env.PLAYWRITER_ALLOW_FOCUS_STEAL = '1'
  } else {
    delete process.env.PLAYWRITER_ALLOW_FOCUS_STEAL
  }
  const relay = await startPlayWriterCDPRelayServer({ port, cdpLogger: noopCdpLogger }).finally(() => {
    if (previousEnv === undefined) {
      delete process.env.PLAYWRITER_ALLOW_FOCUS_STEAL
    } else {
      process.env.PLAYWRITER_ALLOW_FOCUS_STEAL = previousEnv
    }
  })
  const forwardedToExtension: string[] = []
  const sockets: WebSocket[] = []
  try {
    const extension = await openSocket({
      url: `ws://127.0.0.1:${port}/extension`,
      origin: `chrome-extension://${EXTENSION_IDS[1]}`,
    })
    sockets.push(extension)
    extension.on('message', (data) => {
      const message = JSON.parse(data.toString()) as { id?: number; method?: string; params?: { method?: string } }
      if (message.method === 'forwardCDPCommand' && message.params?.method) {
        forwardedToExtension.push(message.params.method)
      }
      if (message.id !== undefined) {
        extension.send(JSON.stringify({ id: message.id, result: {} }))
      }
    })

    const client = await openSocket({ url: `ws://127.0.0.1:${port}/cdp/focus-test?autoCreateInitialTab=false` })
    sockets.push(client)
    const send = (command: { id: number; method: string; sessionId?: string; params?: object }) => {
      return new Promise<unknown>((resolve) => {
        const onMessage = (data: WebSocket.RawData) => {
          const message = JSON.parse(data.toString()) as { id?: number; result?: unknown; error?: unknown }
          if (message.id !== command.id) {
            return
          }
          client.off('message', onMessage)
          resolve(message.error ? { error: message.error } : message.result)
        }
        client.on('message', onMessage)
        client.send(JSON.stringify(command))
      })
    }

    const responses = {
      'Page.bringToFront': await send({ id: 1, method: 'Page.bringToFront', sessionId: 'pw-tab-1' }),
      'Target.activateTarget': await send({ id: 2, method: 'Target.activateTarget', params: { targetId: 'target-1' } }),
    }
    return { responses, forwardedToExtension, osascriptChildren: getOsascriptChildren() }
  } finally {
    sockets.forEach((ws) => {
      ws.close()
    })
    relay.close()
  }
}

describe('focus steal suppression', () => {
  test('relay answers bringToFront/activateTarget itself and spawns no osascript helpers', async () => {
    expect(await runThroughRelay({ port: 19985, allowFocusSteal: false })).toMatchInlineSnapshot(`
      {
        "forwardedToExtension": [],
        "osascriptChildren": [],
        "responses": {
          "Page.bringToFront": {},
          "Target.activateTarget": {},
        },
      }
    `)
  })

  test('PLAYWRITER_ALLOW_FOCUS_STEAL=1 forwards both commands to the extension', async () => {
    expect(await runThroughRelay({ port: 19986, allowFocusSteal: true })).toMatchInlineSnapshot(`
      {
        "forwardedToExtension": [
          "Page.bringToFront",
          "Target.activateTarget",
        ],
        "osascriptChildren": [],
        "responses": {
          "Page.bringToFront": {},
          "Target.activateTarget": {},
        },
      }
    `)
  })

  test('shouldSuppressFocusSteal only matches focus-stealing methods', () => {
    expect(
      ['Page.bringToFront', 'Target.activateTarget', 'Page.navigate', 'Input.dispatchMouseEvent'].map((method) => {
        return `${method}: ${shouldSuppressFocusSteal({ method, allowFocusSteal: false })} / allow=${shouldSuppressFocusSteal({ method, allowFocusSteal: true })}`
      }),
    ).toMatchInlineSnapshot(`
      [
        "Page.bringToFront: true / allow=false",
        "Target.activateTarget: true / allow=false",
        "Page.navigate: false / allow=false",
        "Input.dispatchMouseEvent: false / allow=false",
      ]
    `)
  })

  test('PLAYWRITER_ALLOW_FOCUS_STEAL opt-out', () => {
    expect(
      ['1', 'true', 'TRUE', '0', '', undefined].map((value) => {
        return `${value}: ${isAllowFocusStealEnv({ PLAYWRITER_ALLOW_FOCUS_STEAL: value })}`
      }),
    ).toMatchInlineSnapshot(`
      [
        "1: true",
        "true: true",
        "TRUE: true",
        "0: false",
        ": false",
        "undefined: false",
      ]
    `)
  })
})
