import { describe, it, expect } from 'vitest'
import {
  buildClickCode,
  buildFillCode,
  buildGotoCode,
  buildPressCode,
  buildWaitCode,
  buildUrlCode,
  buildScreenshotCode,
  buildIndexedActionsCode,
  buildIndexedActCode,
  ROLE_PRIORITY,
  TEXTBOX_ROLES,
} from '../bench/actions.ts'

describe('action code generators', () => {
  describe('buildClickCode', () => {
    it('emits every canonical role when no role is given', () => {
      const code = buildClickCode({ name: 'Sign in', tmp: '/tmp/x.json' })
      for (const role of ROLE_PRIORITY) {
        expect(code).toContain(`"${role}"`)
      }
    })

    it('restricts to a single role when --role is given', () => {
      const code = buildClickCode({ name: 'Save', role: 'button', tmp: '/tmp/x.json' })
      expect(code).toContain('["button"]')
      expect(code).not.toContain('"link"')
    })

    it('escapes the name for JSON safety', () => {
      const code = buildClickCode({ name: 'Say "hi"', tmp: '/tmp/x.json' })
      expect(code).toContain('"Say \\"hi\\""')
    })

    it('emits the within-role overflow guard when acceptFirst is not set', () => {
      const code = buildClickCode({ name: 'Save', tmp: '/tmp/x.json' })
      expect(code).toContain(`if (count > 1)`)
      expect(code).toContain(`"ambiguous"`)
    })

    it('omits the overflow guard when acceptFirst is true', () => {
      const code = buildClickCode({ name: 'Save', tmp: '/tmp/x.json', acceptFirst: true })
      expect(code).not.toMatch(/if \(count > 1\) \{ result = \{ ok: false, error: "ambiguous"/)
    })

    it('includes the cross-role ambiguity check', () => {
      const code = buildClickCode({ name: 'Save', tmp: '/tmp/x.json' })
      expect(code).toContain(`"ambiguous across roles"`)
    })

    it('emits writeFileSync to the supplied tmp path', () => {
      const code = buildClickCode({ name: 'Save', tmp: '/tmp/abc.json' })
      expect(code).toContain('"/tmp/abc.json"')
    })

    describe('not-found diagnostics', () => {
      it('collects candidate names on the failure path', () => {
        const code = buildClickCode({ name: 'Save', tmp: '/tmp/x.json' })
        expect(code).toContain('candidates:')
        expect(code).toContain('candidateTotal:')
        expect(code).toContain('triedRoles: tryRoles')
        expect(code).toContain('evaluateAll')
      })

      it('lowercases the requested name for the similarity check', () => {
        const code = buildClickCode({ name: 'Save Changes', tmp: '/tmp/x.json' })
        expect(code).toContain('const wanted = "Save Changes".toLowerCase()')
      })

      it('caps the candidate list so the error stays readable', () => {
        const code = buildClickCode({ name: 'Save', tmp: '/tmp/x.json' })
        expect(code).toContain('.slice(0, 8)')
      })

      it('bounds the per-role scan so a huge page cannot stall the error path', () => {
        const code = buildClickCode({ name: 'Save', tmp: '/tmp/x.json' })
        expect(code).toContain('els.slice(0, 60)')
      })
    })

    describe('text fallback (divclick / unrolled cards)', () => {
      it('falls back to getByText when role-loop yields not-found and no --role', () => {
        const code = buildClickCode({ name: 'SquatEye', tmp: '/tmp/x.json' })
        expect(code).toContain('getByText("SquatEye", { exact: true })')
        expect(code).toContain('result.error === "not found"')
        // Marker so callers can detect the fallback was used.
        expect(code).toContain('role: "text"')
      })

      it('treats >1 text matches as ambiguous (no acceptFirst)', () => {
        const code = buildClickCode({ name: 'Sirat', tmp: '/tmp/x.json' })
        expect(code).toContain('"ambiguous text match"')
      })

      it('acceptFirst clicks the first text match instead of erroring', () => {
        const code = buildClickCode({ name: 'Sirat', tmp: '/tmp/x.json', acceptFirst: true })
        // With acceptFirst the >1 branch should still click rather than reject.
        expect(code).toMatch(/tcount === 1\s*\|\|\s*tcount > 1/)
      })

      it('skips the text fallback when --role is explicitly passed', () => {
        const code = buildClickCode({ name: 'SquatEye', role: 'button', tmp: '/tmp/x.json' })
        expect(code).not.toContain('getByText')
        expect(code).not.toContain('role: "text"')
      })
    })
  })

  describe('buildFillCode', () => {
    it('tries every textbox-family role', () => {
      const code = buildFillCode({ name: 'Email', value: 'x', tmp: '/tmp/x.json' })
      for (const role of TEXTBOX_ROLES) {
        expect(code).toContain(`"${role}"`)
      }
    })

    it('escapes name and value', () => {
      const code = buildFillCode({ name: 'a"b', value: 'c"d', tmp: '/tmp/x.json' })
      expect(code).toContain('"a\\"b"')
      expect(code).toContain('"c\\"d"')
    })

    it('does NOT emit a settle (fill is sync-DOM)', () => {
      const code = buildFillCode({ name: 'Email', value: 'x', tmp: '/tmp/x.json' })
      expect(code).not.toContain('waitForLoadState')
    })
  })

  describe('buildGotoCode', () => {
    it('includes domcontentloaded and a navigation timeout', () => {
      const code = buildGotoCode({ url: 'https://example.com', tmp: '/tmp/x.json' })
      expect(code).toContain('"domcontentloaded"')
      expect(code).toMatch(/timeout: \d+/)
    })

    it('uses networkidle race for settle (not waitForTimeout)', () => {
      const code = buildGotoCode({ url: 'https://example.com', tmp: '/tmp/x.json' })
      expect(code).toContain('networkidle')
      expect(code).not.toContain('waitForTimeout')
    })

    it('recovers from Frame-detached redirects by treating navigation as committed', () => {
      const code = buildGotoCode({ url: 'https://example.com', tmp: '/tmp/x.json' })
      expect(code).toMatch(/Frame \(was\|has been\) detached/)
      expect(code).toContain('redirected: true')
      // Recovery must NOT call waitForLoadState("domcontentloaded") —
      // on real SPA redirects the JS context briefly goes unusable and
      // that wait hangs. The success-path settle (networkidle) is fine.
      expect(code).not.toContain('waitForLoadState("domcontentloaded"')
    })

    it('propagates non-detach errors verbatim', () => {
      const code = buildGotoCode({ url: 'https://example.com', tmp: '/tmp/x.json' })
      // The non-matching branch sets ok:false with the original message.
      expect(code).toContain('ok: false, error: msg')
    })
  })

  describe('buildPressCode', () => {
    it('forwards the key verbatim', () => {
      const code = buildPressCode({ key: 'Enter', tmp: '/tmp/x.json' })
      expect(code).toContain('"Enter"')
    })

    it('forwards modifier-combo keys verbatim', () => {
      const code = buildPressCode({ key: 'Control+A', tmp: '/tmp/x.json' })
      expect(code).toContain('"Control+A"')
    })

    it('uses networkidle race for settle', () => {
      const code = buildPressCode({ key: 'Enter', tmp: '/tmp/x.json' })
      expect(code).toContain('networkidle')
    })
  })

  describe('buildWaitCode', () => {
    it('uses provided timeout', () => {
      const code = buildWaitCode({ name: 'Done', tmp: '/tmp/x.json', timeoutMs: 12345 })
      expect(code).toContain('12345')
    })

    it('defaults to 5000ms when timeoutMs is omitted', () => {
      const code = buildWaitCode({ name: 'Done', tmp: '/tmp/x.json' })
      expect(code).toContain('5000')
    })

    it('uses event-driven waitFor (no polling loop)', () => {
      const code = buildWaitCode({ name: 'Welcome', tmp: '/tmp/x.json' })
      expect(code).toContain('waitFor')
      expect(code).not.toContain('while (Date.now()')
    })

    it('emits a single direct waitFor call when --role is given', () => {
      const code = buildWaitCode({ name: 'Welcome', role: 'heading', tmp: '/tmp/x.json' })
      expect(code).toContain('"heading"')
      // Single-role path doesn't emit the multi-role race construct.
      expect(code).not.toContain('Promise.race')
    })

    it('races waitFor across role priority when no role given', () => {
      const code = buildWaitCode({ name: 'Welcome', tmp: '/tmp/x.json' })
      expect(code).toContain('Promise.race')
      expect(code).toContain('"heading"')
      expect(code).toContain('"button"')
    })
  })

  describe('buildUrlCode', () => {
    it('calls page.url() and writes the result', () => {
      const code = buildUrlCode({ tmp: '/tmp/x.json' })
      expect(code).toContain('page.url()')
      expect(code).toContain('ok: true')
      expect(code).toContain('"/tmp/x.json"')
    })

    it('wraps the call in try/catch so a thrown error becomes ok:false', () => {
      const code = buildUrlCode({ tmp: '/tmp/x.json' })
      expect(code).toContain('try')
      expect(code).toContain('catch')
      expect(code).toContain('ok: false')
    })
  })

  describe('buildScreenshotCode', () => {
    it('emits page.screenshot and writes the buffer to the supplied path', () => {
      const code = buildScreenshotCode({ path: '/tmp/shot.png', tmp: '/tmp/x.json' })
      expect(code).toContain('page.screenshot(')
      expect(code).toContain('writeFileSync("/tmp/shot.png"')
      expect(code).toContain('path: "/tmp/shot.png"')
    })

    it('defaults to viewport screenshot (no fullPage option)', () => {
      const code = buildScreenshotCode({ path: '/tmp/shot.png', tmp: '/tmp/x.json' })
      expect(code).toContain('page.screenshot({})')
    })

    it('emits fullPage:true when --full-page is set', () => {
      const code = buildScreenshotCode({ path: '/tmp/shot.png', fullPage: true, tmp: '/tmp/x.json' })
      expect(code).toContain('fullPage: true')
    })

    it('escapes paths for JSON safety', () => {
      const code = buildScreenshotCode({ path: 'a"b.png', tmp: '/tmp/x.json' })
      expect(code).toContain('"a\\"b.png"')
    })

    it('records buffer byte length so callers can sanity-check the file size', () => {
      const code = buildScreenshotCode({ path: '/tmp/shot.png', tmp: '/tmp/x.json' })
      expect(code).toContain('bytes: buf.length')
    })
  })

  describe('indexed actions', () => {
    it('captures an AX-backed action snapshot', () => {
      const code = buildIndexedActionsCode({ tmp: '/tmp/actions.json' })
      expect(code).toContain('getActionSnapshot({ page })')
      expect(code).toContain('writeFileSync("/tmp/actions.json"')
    })

    it('executes a click by explicit observed ref', () => {
      const code = buildIndexedActCode({
        ref: 'a1b2c3d4:e7',
        operation: { kind: 'click' },
        tmp: '/tmp/action.json',
      })
      expect(code).toContain('actOnRef')
      expect(code).toContain('ref: "a1b2c3d4:e7"')
      expect(code).toContain('"kind":"click"')
      expect(code).toContain('networkidle')
    })

    it('keeps fill values inside the discriminated operation', () => {
      const code = buildIndexedActCode({
        ref: 'a1b2c3d4:e3',
        operation: { kind: 'fill', value: 'user@example.com' },
        tmp: '/tmp/action.json',
      })
      expect(code).toContain('"kind":"fill","value":"user@example.com"')
      expect(code).not.toContain('networkidle')
    })
  })
})
