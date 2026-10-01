import { afterAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import type { MustLocateItem } from '../types.ts';
import { verifyAgainst, verifyStructural } from '../accuracy/verify.ts';

let browser: Browser;

async function getBrowser(): Promise<Browser> {
  if (!browser) browser = await chromium.launch({ headless: true });
  return browser;
}

afterAll(async () => {
  if (browser) await browser.close();
});

const HTML = `<!doctype html>
<html><body>
  <h1>Welcome</h1>
  <a href="#">Home</a>
  <button>Sign up</button>
</body></html>`;

const items: MustLocateItem[] = [
  { role: 'heading', name: 'Welcome' },
  { role: 'link', name: 'Home' },
  { role: 'button', name: 'Sign up' },
];

describe('verifyAgainst', () => {
  it('reports 100% when snapshot and DOM both contain all items', async () => {
    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();
    await page.setContent(HTML);
    const snapshot = `
- heading "Welcome"
- link "Home"
- button "Sign up"
`;
    const result = await verifyAgainst(items, page, snapshot, 'test');
    expect(result.total).toBe(3);
    expect(result.presentInSnapshot).toBe(3);
    expect(result.resolvableOnPage).toBe(3);
    expect(result.pct).toBe(1);
    expect(result.missingFromSnapshot).toEqual([]);
    expect(result.unresolvable).toEqual([]);
    await ctx.close();
  });

  it('flags items missing from the snapshot text', async () => {
    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();
    await page.setContent(HTML);
    // Snapshot intentionally omits "Sign up"
    const snapshot = `
- heading "Welcome"
- link "Home"
`;
    const result = await verifyAgainst(items, page, snapshot, 'test');
    expect(result.presentInSnapshot).toBe(2);
    expect(result.missingFromSnapshot).toEqual([{ role: 'button', name: 'Sign up' }]);
    // DOM still has it, so resolvable should remain 3
    expect(result.resolvableOnPage).toBe(3);
    await ctx.close();
  });

  it('flags items that cannot be resolved on the page', async () => {
    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();
    // DOM missing the button
    await page.setContent(`<!doctype html><html><body>
      <h1>Welcome</h1>
      <a href="#">Home</a>
    </body></html>`);
    const snapshot = `
- heading "Welcome"
- link "Home"
- button "Sign up"
`;
    const result = await verifyAgainst(items, page, snapshot, 'test');
    expect(result.presentInSnapshot).toBe(3);
    expect(result.resolvableOnPage).toBe(2);
    expect(result.unresolvable).toEqual([{ role: 'button', name: 'Sign up' }]);
    expect(result.pct).toBeCloseTo(2 / 3);
    await ctx.close();
  });
});

describe('verifyStructural', () => {
  const items: MustLocateItem[] = [
    { role: 'heading', name: 'Welcome' },
    { role: 'link', name: 'Home' },
    { role: 'button', name: 'Sign up' },
  ];

  it('reports 100% when all items present in snapshot text', () => {
    const snapshot = `- heading "Welcome"
- link "Home"
- button "Sign up"
`;
    const r = verifyStructural({ fixtureId: 'live', snapshotText: snapshot, items });
    expect(r.total).toBe(3);
    expect(r.presentInSnapshot).toBe(3);
    expect(r.resolvableOnPage).toBe(3);
    expect(r.pct).toBe(1);
    expect(r.missingFromSnapshot).toEqual([]);
  });

  it('flags items missing from the candidate snapshot', () => {
    const snapshot = `- heading "Welcome"
- link "Home"
`;
    const r = verifyStructural({ fixtureId: 'live', snapshotText: snapshot, items });
    expect(r.presentInSnapshot).toBe(2);
    expect(r.missingFromSnapshot).toEqual([{ role: 'button', name: 'Sign up' }]);
    expect(r.pct).toBeCloseTo(2 / 3);
  });

  it('rejects substring-only matches (link "Foo" must not satisfy {role:link,name:"Fo"})', () => {
    const snapshot = `- link "Foobar"\n`;
    const r = verifyStructural({
      fixtureId: 'live',
      snapshotText: snapshot,
      items: [{ role: 'link', name: 'Foo' }],
    });
    expect(r.presentInSnapshot).toBe(0);
  });
});
