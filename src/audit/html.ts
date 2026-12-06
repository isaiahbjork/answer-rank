import { parse, type DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

/** What a crawler that does not run JavaScript can read from a page's HTML. */
export interface PageFacts {
  title: string;
  description: string;
  lang: string;
  canonical: string;
  h1: string[];
  metaRobots: string;
  /** Text a reader sees, in document order: body text, excluding script, style, template and hidden elements. */
  text: string;
  words: number;
  /** Raw contents of every <script type="application/ld+json">. */
  jsonLd: string[];
  /** True when the body is little more than an empty mount point (#root, #app, #__next) plus scripts. */
  emptyShell: boolean;
}

const SKIP = new Set(["script", "style", "noscript", "template", "svg", "head", "iframe", "object", "canvas"]);
const BLOCK = new Set([
  "p", "div", "section", "article", "header", "footer", "main", "aside", "nav", "li", "ul", "ol", "h1", "h2", "h3",
  "h4", "h5", "h6", "tr", "td", "th", "table", "br", "blockquote", "figcaption", "dt", "dd", "summary", "details",
  "button", "label", "option",
]);

const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value;

function isElement(n: Node): n is Element {
  return "tagName" in n;
}

function textOf(n: Node, out: string[]): void {
  if (n.nodeName === "#text") {
    out.push((n as DefaultTreeAdapterMap["textNode"]).value);
    return;
  }
  if (!isElement(n)) return;
  if (SKIP.has(n.tagName)) return;
  if (attr(n, "hidden") !== undefined) return;
  if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(n, "style") ?? "")) return;
  const block = BLOCK.has(n.tagName);
  if (block) out.push("\n");
  for (const c of n.childNodes) textOf(c, out);
  if (n.tagName === "img" && attr(n, "alt")) out.push(` ${attr(n, "alt")} `);
  if (block) out.push("\n");
}

function walk(n: Node, visit: (el: Element) => void): void {
  if (isElement(n)) visit(n);
  const kids = "childNodes" in n ? (n.childNodes as Node[]) : [];
  for (const c of kids) walk(c, visit);
  if (isElement(n) && n.tagName === "template")
    for (const c of (n as DefaultTreeAdapterMap["template"]).content.childNodes) walk(c, visit);
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export function tidy(text: string): string {
  return text
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n[\n ]*/g, "\n")
    .trim();
}

export function pageFacts(html: string): PageFacts {
  const doc = parse(html);
  let title = "",
    description = "",
    lang = "",
    canonical = "",
    metaRobots = "";
  const h1: string[] = [];
  const jsonLd: string[] = [];
  let body: Element | null = null;
  walk(doc, (el) => {
    switch (el.tagName) {
      case "html":
        lang = attr(el, "lang") ?? "";
        break;
      case "title":
        if (!title) title = tidy(el.childNodes.map((c) => ("value" in c ? c.value : "")).join(""));
        break;
      case "meta": {
        const name = (attr(el, "name") ?? "").toLowerCase();
        if (name === "description") description = attr(el, "content") ?? "";
        if (name === "robots") metaRobots = (attr(el, "content") ?? "").toLowerCase();
        break;
      }
      case "link":
        if ((attr(el, "rel") ?? "").toLowerCase().split(/\s+/).includes("canonical")) canonical = attr(el, "href") ?? "";
        break;
      case "script":
        if ((attr(el, "type") ?? "").toLowerCase() === "application/ld+json")
          jsonLd.push(el.childNodes.map((c) => ("value" in c ? c.value : "")).join(""));
        break;
      case "h1": {
        const parts: string[] = [];
        textOf(el, parts);
        const t = tidy(parts.join(" "));
        if (t) h1.push(t);
        break;
      }
      case "body":
        body = el;
        break;
    }
  });
  const parts: string[] = [];
  if (body) textOf(body, parts);
  const text = tidy(parts.join(""));
  const words = countWords(text);
  let emptyShell = false;
  if (body && words < 30) {
    const ids = new Set<string>();
    walk(body, (el) => {
      const id = attr(el, "id");
      if (id) ids.add(id);
    });
    emptyShell = ["root", "app", "__next", "__nuxt", "svelte"].some((id) => ids.has(id));
  }
  return { title, description, lang, canonical, h1, metaRobots, text, words, jsonLd, emptyShell };
}
