import { describe, expect, test } from 'vitest'
import { getFocusRestoreTarget, isAllowFocusStealEnv, type FrontAppEvent } from './focus-guard.js'

const app = (bundleId: string, ages: Partial<Pick<FrontAppEvent, 'mouseAge' | 'flagsAge'>> = {}): FrontAppEvent => {
  return { bundleId, name: bundleId.split('.').pop() || bundleId, mouseAge: 30, flagsAge: 30, ...ages }
}

describe('getFocusRestoreTarget', () => {
  test('restores only programmatic browser activations during agent activity', () => {
    const cases: Array<[string, Parameters<typeof getFocusRestoreTarget>[0]]> = [
      ['agent popup steals from editor', { previous: app('com.fahim.superharness.mac'), current: app('com.google.Chrome'), armed: true }],
      ['same switch while not armed', { previous: app('com.fahim.superharness.mac'), current: app('com.google.Chrome'), armed: false }],
      ['user clicked Chrome in Dock', { previous: app('com.apple.Terminal'), current: app('com.google.Chrome', { mouseAge: 0.2 }), armed: true }],
      ['user Cmd-Tabbed to Chrome', { previous: app('com.apple.Terminal'), current: app('com.google.Chrome', { flagsAge: 0.3 }), armed: true }],
      ['user switched to a non-browser app', { previous: app('com.google.Chrome'), current: app('com.apple.Terminal'), armed: true }],
      ['browser to browser', { previous: app('com.brave.Browser'), current: app('com.google.Chrome'), armed: true }],
      ['no baseline yet', { previous: null, current: app('com.google.Chrome'), armed: true }],
      ['screen was locked', { previous: app('com.apple.loginwindow'), current: app('com.google.Chrome'), armed: true }],
      ['chrome for testing in tests', { previous: app('com.apple.finder'), current: app('com.google.chrome.for.testing'), armed: true }],
    ]
    expect(
      cases.map(([label, input]) => {
        return `${label}: ${getFocusRestoreTarget(input)?.bundleId ?? 'leave alone'}`
      }),
    ).toMatchInlineSnapshot(`
      [
        "agent popup steals from editor: com.fahim.superharness.mac",
        "same switch while not armed: leave alone",
        "user clicked Chrome in Dock: leave alone",
        "user Cmd-Tabbed to Chrome: leave alone",
        "user switched to a non-browser app: leave alone",
        "browser to browser: leave alone",
        "no baseline yet: leave alone",
        "screen was locked: leave alone",
        "chrome for testing in tests: com.apple.finder",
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
