import { chromium, type Browser, type Page } from 'playwright';
import type { AccuracyResult, MustLocateItem } from '../types.ts';
import { parse, walk } from '../bench/snapshot-tree.ts';

let _browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (_browserPromise) {
    const browser = await _browserPromise;
    if (browser.isConnected()) return browser;
  }
  const launch = chromium.launch({ headless: true });
  _browserPromise = launch;
  try {
    return await launch;
  } catch (error) {
    if (_browserPromise === launch) _browserPromise = null;
    throw error;
  }
}

export async function closeBrowser(): Promise<void> {
  if (!_browserPromise) return;
  const browserPromise = _browserPromise;
  _browserPromise = null;
  const browser = await browserPromise;
  await browser.close();
}

function indexSnapshot(snapshotText: string): Set<string> {
  const seen = new Set<string>();
  walk(parse(snapshotText), (n) => {
    if (n.name !== undefined) seen.add(`${n.role}\0${n.name}`);
  });
  return seen;
}

export async function verifyAgainst(
  items: MustLocateItem[],
  page: Page,
  snapshotText: string,
  fixtureId: string,
): Promise<AccuracyResult> {
  const present = indexSnapshot(snapshotText);
  const missingFromSnapshot: MustLocateItem[] = [];
  const unresolvable: MustLocateItem[] = [];
  let presentInSnapshot = 0;
  let resolvableOnPage = 0;

  for (const item of items) {
    if (present.has(`${item.role}\0${item.name}`)) {
      presentInSnapshot++;
    } else {
      missingFromSnapshot.push(item);
    }

    let count = 0;
    try {
      count = await page.getByRole(item.role, { name: item.name }).count();
    } catch {
      count = 0;
    }
    if (count >= 1) {
      resolvableOnPage++;
    } else {
      unresolvable.push(item);
    }
  }

  const total = items.length;
  return {
    fixtureId,
    total,
    presentInSnapshot,
    resolvableOnPage,
    missingFromSnapshot,
    unresolvable,
    pct: total === 0 ? 1 : resolvableOnPage / total,
  };
}

export async function verify(args: {
  fixtureId: string;
  fixtureUrl: string;
  snapshotText: string;
  items: MustLocateItem[];
}): Promise<AccuracyResult> {
  const browser = await getBrowser();
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(args.fixtureUrl);
    return await verifyAgainst(args.items, page, args.snapshotText, args.fixtureId);
  } finally {
    await context.close();
  }
}

// Structural-only verification: no live DOM round-trip. For live fixtures
// where the baseline was captured against an authenticated SPA we cannot
// re-render headlessly. The trust contract: playwriter found the items when
// freezing the baseline, so the {role,name} pairs are valid; we only verify
// the candidate transform didn't drop any of them.
export function verifyStructural(args: {
  fixtureId: string;
  snapshotText: string;
  items: MustLocateItem[];
}): AccuracyResult {
  const present = indexSnapshot(args.snapshotText);
  const missingFromSnapshot: MustLocateItem[] = [];
  let presentInSnapshot = 0;
  for (const item of args.items) {
    if (present.has(`${item.role}\0${item.name}`)) {
      presentInSnapshot++;
    } else {
      missingFromSnapshot.push(item);
    }
  }
  const total = args.items.length;
  return {
    fixtureId: args.fixtureId,
    total,
    presentInSnapshot,
    resolvableOnPage: presentInSnapshot,
    missingFromSnapshot,
    unresolvable: missingFromSnapshot,
    pct: total === 0 ? 1 : presentInSnapshot / total,
  };
}
