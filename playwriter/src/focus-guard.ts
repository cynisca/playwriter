/**
 * Keep agent browser automation from taking the user's foreground app.
 *
 * `Page.bringToFront` and `Target.activateTarget` activate the tab AND its
 * window, which makes Chrome the frontmost OS app. Screenshots, clicks and
 * typing all work on background tabs without them, so the relay answers both
 * with `{}` instead of forwarding them to the extension.
 *
 * This is deliberately passive: the relay never spawns OS helpers (no
 * osascript / AppleScript activation) to snap focus back after the fact.
 *
 * Disable with PLAYWRITER_ALLOW_FOCUS_STEAL=1.
 */

export const FOCUS_STEALING_CDP_METHODS: ReadonlySet<string> = new Set(['Page.bringToFront', 'Target.activateTarget'])

export function isAllowFocusStealEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.PLAYWRITER_ALLOW_FOCUS_STEAL?.toLowerCase()
  return value === '1' || value === 'true'
}

export function shouldSuppressFocusSteal({ method, allowFocusSteal }: { method: string; allowFocusSteal: boolean }): boolean {
  return !allowFocusSteal && FOCUS_STEALING_CDP_METHODS.has(method)
}
