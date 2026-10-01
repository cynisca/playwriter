// Manual / on-demand fixture capture helper.
//
// Usage:  tsx fixtures/capture.ts <url> <slug>
//   e.g.  tsx fixtures/capture.ts https://example.com/pricing 03-example-pricing
//
// Asset rewriting is OUT OF SCOPE. The captured HTML is dumped verbatim;
// external CSS/JS/image refs will likely 404 when re-served from the local
// fixture host. Pick fixtures whose key interactive elements (the must-locate
// set) survive without their original assets — i.e. semantic markup that
// renders sensibly even when stylesheets and scripts are unavailable.

import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function main() {
  const [, , url, slug] = process.argv;
  if (!url || !slug) {
    console.error("usage: tsx fixtures/capture.ts <url> <slug>");
    process.exit(1);
  }
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    const html = await page.evaluate(
      () => document.documentElement.outerHTML,
    );
    const out = join(__dirname, "pages", `${slug}.html`);
    await writeFile(out, html, "utf8");
    console.log(`captured ${url} -> ${out} (${html.length} bytes)`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
