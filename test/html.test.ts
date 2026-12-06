import { describe, expect, it } from "vitest";
import { pageFacts } from "../src/audit/html.ts";
import { coverage } from "../src/audit/render.ts";

describe("page facts", () => {
  it("reads the text a person sees, not scripts, styles or hidden elements", () => {
    const f = pageFacts(`<!doctype html><html lang="en"><head><title>Hollis Flowers</title>
      <meta name="description" content="Florist in Portland"><meta name="robots" content="index, follow">
      <script type="application/ld+json">{"@type":"Florist","name":"Hollis Flowers"}</script></head>
      <body><h1>Hollis <em>Flowers</em></h1><p>Open Tuesday&nbsp;to Sunday.</p>
      <script>var hidden = "script text";</script><style>p{}</style><div hidden>secret</div>
      <p style="display:none">also hidden</p><img src="a.jpg" alt="A bouquet"><template><p>later</p></template></body></html>`);
    expect(f.title).toBe("Hollis Flowers");
    expect(f.lang).toBe("en");
    expect(f.h1).toEqual(["Hollis Flowers"]);
    expect(f.text).toBe("Hollis Flowers\nOpen Tuesday to Sunday.\nA bouquet");
    expect(f.jsonLd).toHaveLength(1);
    expect(f.emptyShell).toBe(false);
  });

  it("recognises an app shell that renders nothing without JavaScript", () => {
    const f = pageFacts(`<html><body><div id="root"></div><script src="/app.js"></script></body></html>`);
    expect(f.words).toBe(0);
    expect(f.emptyShell).toBe(true);
  });

  it("measures how much of the rendered text was already in the HTML", () => {
    const c = coverage("Fresh flowers daily", "Fresh flowers daily. Order online now");
    expect(c.coverage).toBeCloseTo(3 / 6);
    expect(c.missing).toEqual(["order", "online", "now"]);
  });
});
