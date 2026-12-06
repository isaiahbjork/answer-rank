/**
 * Optional: load the page in headless Chrome to compare what JavaScript adds. Uses playwright-core
 * (an optional dependency, no browser download) with the Chrome already installed on the machine.
 */
export interface Renderer {
  text(url: string): Promise<string>;
  close(): Promise<void>;
}

export async function chromeRenderer(): Promise<Renderer> {
  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    throw new Error("--render needs the optional dependency playwright-core (npm install playwright-core)");
  }
  let browser: import("playwright-core").Browser;
  try {
    browser = await pw.chromium.launch({ channel: "chrome", headless: true });
  } catch {
    try {
      browser = await pw.chromium.launch({ headless: true });
    } catch (e) {
      throw new Error(
        `--render could not start Chrome: install Google Chrome, or run "npx playwright-core install chromium". (${(e as Error).message.split("\n")[0]})`,
      );
    }
  }
  return {
    async text(url) {
      const page = await browser.newPage();
      try {
        await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 });
        return await page.evaluate(() => document.body?.innerText ?? "");
      } finally {
        await page.close();
      }
    },
    close: () => browser.close(),
  };
}

/** Share of the rendered page's words that were already in the HTML (counted with repeats). */
export function coverage(rawText: string, renderedText: string): { coverage: number; missing: string[] } {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? [];
  const have = new Map<string, number>();
  for (const w of words(rawText)) have.set(w, (have.get(w) ?? 0) + 1);
  const rendered = words(renderedText);
  if (rendered.length === 0) return { coverage: 1, missing: [] };
  let hit = 0;
  const missing: string[] = [];
  for (const w of rendered) {
    const n = have.get(w) ?? 0;
    if (n > 0) {
      have.set(w, n - 1);
      hit++;
    } else if (missing.length < 30) missing.push(w);
  }
  return { coverage: hit / rendered.length, missing };
}
