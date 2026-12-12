/**
 * macOS focus guard: keep agent browser automation from taking the user's
 * foreground app.
 *
 * Why this exists: Chrome activates its window (and therefore becomes the
 * frontmost macOS app) whenever a page opens a new tab or popup from a user
 * gesture — `window.open()`, `target=_blank` links, OAuth popups. CDP input
 * events count as user gestures, so an agent clicking "Log into Instagram"
 * pulls Chrome in front of whatever the human is doing. Neither CDP nor the
 * extension APIs can open that tab inactive while keeping `window.opener`
 * (which OAuth flows need), so we detect the activation instead and hand
 * focus back to the previous app.
 *
 * The guard is armed by relay CDP traffic (any command from a Playwright
 * client arms it for `armMs`). While armed, a long-lived JXA helper reports
 * frontmost-app changes. If a Chromium browser becomes frontmost with no
 * recent user mouse click or modifier key, we re-activate the previous app.
 * Real user switches (Dock click, Cmd-Tab, clicking a link in another app)
 * involve a mouse-down or modifier event and are left alone.
 *
 * Disable with PLAYWRITER_ALLOW_FOCUS_STEAL=1.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { Socket } from 'node:net'
import readline from 'node:readline'

export const BROWSER_BUNDLE_IDS: ReadonlySet<string> = new Set([
  'com.google.Chrome',
  'com.google.Chrome.beta',
  'com.google.Chrome.dev',
  'com.google.Chrome.canary',
  'com.google.chrome.for.testing',
  'org.chromium.Chromium',
  'com.brave.Browser',
  'com.microsoft.edgemac',
  'company.thebrowser.Browser',
  'com.vivaldi.Vivaldi',
  'com.operasoftware.Opera',
])

const NON_RESTORABLE_BUNDLE_IDS: ReadonlySet<string> = new Set([
  'com.apple.loginwindow',
  'com.apple.ScreenSaver.Engine',
])

export type FrontAppEvent = {
  bundleId: string
  name: string
  /** seconds since the last mouse-down of any button (OS HID events only, not CDP input) */
  mouseAge: number
  /** seconds since the last modifier-key change (Cmd-Tab, Spotlight, launcher hotkeys) */
  flagsAge: number
}

export function isAllowFocusStealEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.PLAYWRITER_ALLOW_FOCUS_STEAL?.toLowerCase()
  return value === '1' || value === 'true'
}

/** Returns the app to re-activate, or null when focus should be left alone. */
export function getFocusRestoreTarget({
  previous,
  current,
  armed,
  userInputGraceSec = 1,
}: {
  previous: FrontAppEvent | null
  current: FrontAppEvent
  armed: boolean
  userInputGraceSec?: number
}): FrontAppEvent | null {
  if (!armed || !previous) {
    return null
  }
  if (!BROWSER_BUNDLE_IDS.has(current.bundleId)) {
    return null
  }
  if (!previous.bundleId || BROWSER_BUNDLE_IDS.has(previous.bundleId)) {
    return null
  }
  if (NON_RESTORABLE_BUNDLE_IDS.has(previous.bundleId)) {
    return null
  }
  if (current.mouseAge < userInputGraceSec || current.flagsAge < userInputGraceSec) {
    return null
  }
  return previous
}

// Polls NSWorkspace.frontmostApplication every 25ms (spinning the run loop so
// the value stays fresh) and prints one JSON line per change. A heartbeat line
// every 2s makes the helper die from SIGPIPE if the relay goes away.
const HELPER_SCRIPT = `
ObjC.import('AppKit'); ObjC.import('CoreGraphics');
function run() {
  const ws = $.NSWorkspace.sharedWorkspace;
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  const write = (obj) => { out.writeData($(JSON.stringify(obj) + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)); };
  const age = (type) => $.CGEventSourceSecondsSinceLastEventType(0, type);
  let prev = null; let lastBeat = Date.now();
  while (true) {
    $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.025));
    let bundleId = ''; let name = '';
    try { const app = ws.frontmostApplication; bundleId = app.bundleIdentifier.js || ''; name = app.localizedName.js || ''; } catch (e) {}
    if (bundleId !== prev) {
      prev = bundleId; lastBeat = Date.now();
      write({ type: 'front', bundleId, name, mouseAge: Math.min(age(1), age(3), age(25)), flagsAge: age(12) });
    } else if (Date.now() - lastBeat > 2000) {
      lastBeat = Date.now(); write({ type: 'beat' });
    }
  }
}
`

// Blocks on stdin (zero CPU while idle), activates the bundle id on each line
// and acks. Kept warm so a restore costs one Apple Event instead of an
// osascript spawn. Exits on stdin EOF, i.e. when the relay goes away.
const ACTIVATOR_SCRIPT = `
ObjC.import('Foundation');
function run() {
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  let buf = '';
  while (true) {
    const data = stdin.availableData;
    if (Number(data.length) === 0) return;
    buf += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
    let i;
    while ((i = buf.indexOf('\\n')) >= 0) {
      const id = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      let ack = 'ok';
      try { Application(id).activate(); } catch (e) { ack = 'error ' + String(e).replace(/\\s+/g, ' '); }
      out.writeData($(ack + '\\n').dataUsingEncoding($.NSUTF8StringEncoding));
    }
  }
}
`

const BUNDLE_ID_PATTERN = /^[A-Za-z0-9.-]+$/

export type FocusGuard = {
  /** Mark agent activity; keeps the guard watching for `armMs`. */
  arm(): void
  dispose(): void
}

export function createFocusGuard({
  logger,
  armMs = 3000,
  idleShutdownMs = 10 * 60 * 1000,
  enabled = process.platform === 'darwin' && !isAllowFocusStealEnv(),
}: {
  logger?: { log(...args: unknown[]): void }
  armMs?: number
  idleShutdownMs?: number
  enabled?: boolean
} = {}): FocusGuard {
  let watcher: ChildProcess | null = null
  let activator: ChildProcess | null = null
  let armedUntil = 0
  let previous: FrontAppEvent | null = null
  let shutdownTimer: NodeJS.Timeout | null = null
  let ackTimer: NodeJS.Timeout | null = null
  let restoreBroken = false
  let disposed = false

  const spawnJxa = ({ script, onLine }: { script: string; onLine: (line: string) => void }) => {
    const child = spawn('osascript', ['-l', 'JavaScript', '-e', script], {
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    child.unref()
    const stdout = child.stdout as Socket | null
    const stdin = child.stdin as Socket | null
    stdout?.unref()
    stdin?.unref()
    // EPIPE when the helper already exited; exit handlers below reset state.
    child.stdin?.on('error', () => {})
    child.on('error', (error) => {
      logger?.log(`[FocusGuard] helper failed to start: ${error.message}`)
    })
    if (stdout) {
      readline.createInterface({ input: stdout }).on('line', onLine)
    }
    return child
  }

  const stopHelpers = () => {
    if (shutdownTimer) {
      clearTimeout(shutdownTimer)
      shutdownTimer = null
    }
    if (ackTimer) {
      clearTimeout(ackTimer)
      ackTimer = null
    }
    watcher?.kill()
    activator?.kill()
    watcher = null
    activator = null
    previous = null
  }

  const ensureActivator = (): ChildProcess => {
    if (activator) {
      return activator
    }
    const child = spawnJxa({
      script: ACTIVATOR_SCRIPT,
      onLine: (line) => {
        if (ackTimer) {
          clearTimeout(ackTimer)
          ackTimer = null
        }
        if (line !== 'ok') {
          logger?.log(`[FocusGuard] activate failed: ${line.slice(0, 200)}`)
        }
      },
    })
    child.on('exit', () => {
      if (activator === child) activator = null
    })
    activator = child
    return child
  }

  const restore = (target: FrontAppEvent, from: FrontAppEvent) => {
    if (restoreBroken || !BUNDLE_ID_PATTERN.test(target.bundleId)) {
      return
    }
    const child = ensureActivator()
    child.stdin?.write(`${target.bundleId}\n`)
    // If activation ever blocks (e.g. an Automation consent prompt), stop
    // trying instead of stacking prompts in front of the user.
    if (!ackTimer) {
      ackTimer = setTimeout(() => {
        ackTimer = null
        restoreBroken = true
        child.kill()
        logger?.log(`[FocusGuard] activate did not answer within 2s; disabling focus restore for this process`)
      }, 2000)
      ackTimer.unref()
    }
    logger?.log(
      `[FocusGuard] ${from.name || from.bundleId} took focus during agent activity; restored ${target.name || target.bundleId}`,
    )
  }

  const onEvent = (event: FrontAppEvent) => {
    const target = getFocusRestoreTarget({ previous, current: event, armed: Date.now() <= armedUntil })
    previous = event
    if (target) {
      restore(target, event)
      // Keep the restored app as baseline so a second steal in the same
      // command is also handled.
      previous = target
    }
  }

  const startWatcher = () => {
    const child = spawnJxa({
      script: HELPER_SCRIPT,
      onLine: (line) => {
        const parsed = (() => {
          try {
            return JSON.parse(line) as { type?: string } & Partial<FrontAppEvent>
          } catch {
            return null
          }
        })()
        if (parsed?.type !== 'front' || typeof parsed.bundleId !== 'string') {
          return
        }
        onEvent({
          bundleId: parsed.bundleId,
          name: parsed.name || '',
          mouseAge: Number(parsed.mouseAge ?? 0),
          flagsAge: Number(parsed.flagsAge ?? 0),
        })
      },
    })
    child.on('exit', () => {
      if (watcher === child) {
        watcher = null
        previous = null
      }
    })
    watcher = child
  }

  return {
    arm() {
      if (!enabled || disposed) {
        return
      }
      armedUntil = Date.now() + armMs
      if (!watcher) {
        startWatcher()
        ensureActivator()
      }
      if (shutdownTimer) {
        clearTimeout(shutdownTimer)
      }
      shutdownTimer = setTimeout(stopHelpers, armMs + idleShutdownMs)
      shutdownTimer.unref()
    },
    dispose() {
      disposed = true
      stopHelpers()
    },
  }
}
