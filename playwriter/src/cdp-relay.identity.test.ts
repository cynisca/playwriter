import { describe, expect, test } from 'vitest'
import { buildStableExtensionKey } from './cdp-relay.js'

describe('buildStableExtensionKey', () => {
  test('uses per-install identity before shared Google account identity', () => {
    const first = buildStableExtensionKey(
      { browser: 'Chrome', id: 'shared-account', email: 'same@example.com', installId: 'profile-a' },
      'connection-a',
    )
    const second = buildStableExtensionKey(
      { browser: 'Chrome', id: 'shared-account', email: 'same@example.com', installId: 'profile-b' },
      'connection-b',
    )

    expect(first).toBe('install:Chrome:profile-a')
    expect(second).toBe('install:Chrome:profile-b')
    expect(first).not.toBe(second)
  })

  test('keeps account identity as a fallback for older extensions', () => {
    expect(buildStableExtensionKey({ browser: 'Chrome', id: 'account-a' }, 'connection-a')).toBe(
      'profile:account-a',
    )
  })

  test('uses connection identity when no stable metadata is available', () => {
    expect(buildStableExtensionKey({}, 'connection-a')).toBe('connection:connection-a')
  })
})
