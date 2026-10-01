// Code generators for action primitives. Each builder returns a JS string that
// runs inside playwriter's eval sandbox. Output is written to a tmp JSON file
// so the caller can parse a structured result.

export const ROLE_PRIORITY = ['button', 'link', 'tab', 'menuitem', 'checkbox', 'switch', 'radio']

export const TEXTBOX_ROLES = ['textbox', 'searchbox', 'combobox']

// Settle after navigation-prone actions. Race networkidle against a 300ms
// cap: on quiet pages networkidle resolves immediately; on busy pages we
// stop waiting at 300ms. Bounded above, no static delay.
const SETTLE = `try { await page.waitForLoadState("networkidle", { timeout: 300 }); } catch {}`

function jsonLit(s: unknown): string {
  return JSON.stringify(s)
}

function writeResult(tmp: string): string {
  return `require("fs").writeFileSync(${jsonLit(tmp)}, JSON.stringify(result));`
}

// Shared scaffolding for builders that loop over candidate roles, find a
// single matching element by accessible name, and either run an action or
// report ambiguous/not-found.
//
// Cross-role ambiguity: if multiple roles resolve to a match (e.g. a button
// AND a link both named "Save"), refuse with "ambiguous across roles". The
// agent must pass --role to disambiguate. Within-role ambiguity (count > 1
// for one role) follows the same policy unless acceptFirst is set.
function roleLoopBody(args: {
  roles: string[]
  name: string
  acceptFirst: boolean
  // body executed on the resolved match, with `target` bound to the locator
  // and `role` / `count` in scope. Must assign to `result`.
  onMatch: string
}): string {
  const overflowGuard = args.acceptFirst
    ? ''
    : `if (count > 1) { result = { ok: false, error: "ambiguous", role, count }; break; }`
  return `
    const tryRoles = ${jsonLit(args.roles)};
    let result = null;
    const matches = [];
    for (const role of tryRoles) {
      const loc = page.getByRole(role, { name: ${jsonLit(args.name)} });
      const count = await loc.count();
      ${overflowGuard}
      if (count >= 1) {
        matches.push({ role, count, locator: loc });
        if (matches.length >= 2) {
          result = { ok: false, error: "ambiguous across roles", roles: matches.map(m => m.role) };
          break;
        }
      }
    }
    if (!result) {
      if (matches.length === 1) {
        const { role, count, locator } = matches[0];
        const target = count > 1 ? locator.first() : locator;
        try {
          ${args.onMatch}
        } catch (e) {
          result = { ok: false, error: String(e && e.message || e), role };
        }
      } else if (matches.length === 0) {
        // A bare "not found" tells the agent nothing: it cannot see whether the
        // name was wrong, the role was wrong, or the page never loaded. That
        // forces a blind retry loop (measured: 7 consecutive not-found clicks in
        // one session). So on the failure path only, collect the accessible
        // names that ARE present for the roles we tried, and prefer ones that
        // look like the requested name.
        const wanted = ${jsonLit(args.name)}.toLowerCase();
        const seen = [];
        for (const role of tryRoles) {
          try {
            const names = await page.getByRole(role).evaluateAll(els =>
              els.slice(0, 60).map(e =>
                ((e.getAttribute("aria-label") || e.innerText || e.textContent || "")
                  .trim().replace(/\\s+/g, " ").slice(0, 60))
              ).filter(Boolean)
            );
            for (const n of names) seen.push(role + ": " + n);
          } catch {}
        }
        const near = seen.filter(s => {
          const t = s.slice(s.indexOf(": ") + 2).toLowerCase();
          return t.includes(wanted) || wanted.includes(t);
        });
        result = {
          ok: false,
          error: "not found",
          triedRoles: tryRoles,
          url: page.url(),
          candidates: (near.length ? near : seen).slice(0, 8),
          candidateTotal: seen.length,
          nearMatch: near.length > 0,
        };
      }
    }
  `
}

export function buildClickCode(args: { name: string; role?: string; tmp: string; acceptFirst?: boolean }): string {
  const roles = args.role ? [args.role] : ROLE_PRIORITY
  const onMatch = `await target.click(); ${SETTLE} result = { ok: true, role, count, url: page.url() };`
  // Text fallback: when no --role was specified and the role-loop finds
  // nothing, fall back to a text locator. This handles divclick patterns
  // (e.g. card grids) that fire onclick on a wrapper <div> with no role
  // or aria-label, but contain a text span the agent can name. The click
  // event bubbles up through ancestors, so clicking the matched element
  // triggers the wrapper's handler. We only accept exactly one match
  // (else ambiguous) — auto-fallback must not silently click the wrong
  // element when the name occurs multiple times. Skipped when --role is
  // passed: the agent has expressed an explicit intent.
  const textFallback = args.role
    ? ''
    : `
    if (result && result.ok === false && result.error === "not found") {
      const tloc = page.getByText(${jsonLit(args.name)}, { exact: true });
      const tcount = await tloc.count();
      if (tcount === 1${args.acceptFirst ? ' || tcount > 1' : ''}) {
        const target = tcount > 1 ? tloc.first() : tloc;
        try {
          await target.click(); ${SETTLE}
          result = { ok: true, role: "text", count: tcount, url: page.url() };
        } catch (e) {
          result = { ok: false, error: String(e && e.message || e), role: "text" };
        }
      } else if (tcount > 1) {
        result = { ok: false, error: "ambiguous text match", count: tcount };
      }
    }`
  return (
    roleLoopBody({ roles, name: args.name, acceptFirst: !!args.acceptFirst, onMatch }) +
    textFallback +
    writeResult(args.tmp)
  )
}

export function buildFillCode(args: { name: string; value: string; tmp: string }): string {
  const onMatch = `await target.fill(${jsonLit(args.value)}); result = { ok: true, role };`
  return roleLoopBody({ roles: TEXTBOX_ROLES, name: args.name, acceptFirst: false, onMatch }) + writeResult(args.tmp)
}

export function buildGotoCode(args: { url: string; tmp: string }): string {
  // Frame-detach during goto is the SPA-redirect signal: a server or
  // client middleware (Next.js auth gates, router.replace) tears down the
  // initial frame before DCL fires. The navigation still lands. We
  // recover by waiting for DCL on whatever frame the page settles on.
  return `
    let result;
    try {
      await page.goto(${jsonLit(args.url)}, { waitUntil: "domcontentloaded", timeout: 25000 });
      ${SETTLE}
      result = { ok: true, url: page.url() };
    } catch (e) {
      const msg = String(e && e.message || e);
      // SPA redirects (Next.js middleware, auth gates) detach the
      // initial frame mid-goto. The navigation itself has been queued by
      // Chrome and will land; we don't try to wait for DCL on the new
      // frame because the JS context briefly goes unusable across the
      // swap. Subsequent pwl calls (snapshot, wait, click) observe the
      // post-redirect page directly.
      if (/Frame (was|has been) detached|frame got detached/i.test(msg)) {
        let landedUrl = ${jsonLit(args.url)};
        try { landedUrl = page.url(); } catch {}
        result = { ok: true, url: landedUrl, redirected: true };
      } else {
        result = { ok: false, error: msg };
      }
    }
    ${writeResult(args.tmp)}
  `
}

export function buildPressCode(args: { key: string; tmp: string }): string {
  return `
    let result;
    try {
      await page.keyboard.press(${jsonLit(args.key)});
      ${SETTLE}
      result = { ok: true, key: ${jsonLit(args.key)}, url: page.url() };
    } catch (e) {
      result = { ok: false, error: String(e && e.message || e) };
    }
    ${writeResult(args.tmp)}
  `
}

// Event-driven waits via locator.waitFor() — no polling loop. With a
// specific role, one waitFor; without, race waitFor() across the role
// list and take the first to resolve.
export function buildWaitCode(args: { name: string; role?: string; timeoutMs?: number; tmp: string }): string {
  const timeout = args.timeoutMs ?? 5000
  if (args.role) {
    return `
      let result;
      try {
        await page.getByRole(${jsonLit(args.role)}, { name: ${jsonLit(args.name)} }).waitFor({ timeout: ${timeout} });
        result = { ok: true, role: ${jsonLit(args.role)} };
      } catch (e) {
        result = { ok: false, error: "timeout" };
      }
      ${writeResult(args.tmp)}
    `
  }
  const roles = [...ROLE_PRIORITY, ...TEXTBOX_ROLES, 'heading']
  return `
    const tryRoles = ${jsonLit(roles)};
    const waiters = tryRoles.map((role) =>
      page.getByRole(role, { name: ${jsonLit(args.name)} })
        .waitFor({ timeout: ${timeout} })
        .then(() => role)
        .catch(() => null)
    );
    const winner = await Promise.race([
      ...waiters,
      new Promise((resolve) => setTimeout(() => resolve(null), ${timeout})),
    ]);
    const result = winner
      ? { ok: true, role: winner }
      : { ok: false, error: "timeout" };
    ${writeResult(args.tmp)}
  `
}

// Read the current page URL. Trivial, but worth its own primitive: telemetry
// shows ~200 raw `-e` calls reaching for `page.url()`, all of which can be
// served by a stateless one-liner that bypasses the eval-stdout truncation.
export function buildUrlCode(args: { tmp: string }): string {
  return `
    let result;
    try { result = { ok: true, url: page.url() }; }
    catch (e) { result = { ok: false, error: String(e && e.message || e) }; }
    ${writeResult(args.tmp)}
  `
}

// Save a screenshot to a path on the host filesystem. We get the buffer back
// from playwright and write it via require("fs") — same escape hatch we use
// for snapshot/action results, sidestepping playwriter's ScopedFS for the
// agent's chosen destination. PNG only (default for page.screenshot).
export function buildScreenshotCode(args: { path: string; fullPage?: boolean; tmp: string }): string {
  const opts = args.fullPage ? `{ fullPage: true }` : `{}`
  return `
    let result;
    try {
      const buf = await page.screenshot(${opts});
      require("fs").writeFileSync(${jsonLit(args.path)}, buf);
      result = { ok: true, path: ${jsonLit(args.path)}, bytes: buf.length };
    } catch (e) {
      result = { ok: false, error: String(e && e.message || e) };
    }
    ${writeResult(args.tmp)}
  `
}

export interface IndexedAction {
  ref: string
  role: string
  name: string
  operations: Array<'click' | 'fill'>
}

export interface IndexedActionSnapshot {
  generation: string
  url: string
  actions: IndexedAction[]
}

export function buildIndexedActionsCode(args: { tmp: string }): string {
  return `
    const result = await getActionSnapshot({ page });
    ${writeResult(args.tmp)}
  `
}

export function buildIndexedActCode(args: {
  ref: string
  operation: { kind: 'click' } | { kind: 'fill'; value: string }
  tmp: string
}): string {
  return `
    let result;
    try {
      const action = await actOnRef({
        page,
        ref: ${jsonLit(args.ref)},
        operation: ${jsonLit(args.operation)},
      });
      ${args.operation.kind === 'click' ? SETTLE : ''}
      result = { ok: true, ...action };
    } catch (e) {
      result = { ok: false, error: String(e && e.message || e) };
    }
    ${writeResult(args.tmp)}
  `
}

export interface ActionResult {
  ok: boolean
  error?: string
  role?: string
  roles?: string[]
  count?: number
  url?: string
  key?: string
  path?: string
  bytes?: number
  // Populated only on a not-found failure, to make the miss diagnosable.
  triedRoles?: string[]
  candidates?: string[]
  candidateTotal?: number
  nearMatch?: boolean
  ref?: string
  kind?: 'click' | 'fill'
}

export function emitActionResult(result: ActionResult | undefined): void {
  if (!result) return
  if (result.ok) {
    const detail = result.url ? ` url=${result.url}` : result.role ? ` role=${result.role}` : ''
    process.stdout.write(`ok${detail}\n`)
  } else {
    let detail = ''
    if (result.roles && result.roles.length > 1) {
      detail = ` (matched: ${result.roles.join(', ')} — pass --role to disambiguate)`
    } else if (result.role) {
      detail = ` (role=${result.role}${result.count != null ? `, count=${result.count}` : ''})`
    } else if (result.error === 'not found' && result.triedRoles) {
      detail = ` (tried roles: ${result.triedRoles.join(', ')})`
    }
    process.stderr.write(`error: ${result.error ?? 'unknown'}${detail}\n`)
    // On a not-found, show what IS on the page so the next attempt is informed
    // rather than another guess.
    if (result.error === 'not found' && result.candidates) {
      if (result.candidates.length === 0) {
        process.stderr.write(
          `[pwl] no elements of those roles on ${result.url ?? 'the page'} — wrong page, not yet loaded, or inside an iframe\n`,
        )
      } else {
        const label = result.nearMatch ? 'similar names present' : 'names present'
        process.stderr.write(`[pwl] ${label} (${result.candidateTotal} total):\n`)
        for (const c of result.candidates) process.stderr.write(`[pwl]   ${c}\n`)
        process.stderr.write(`[pwl] use the exact name, or --role to narrow, or --first to accept a duplicate\n`)
      }
    }
  }
}
