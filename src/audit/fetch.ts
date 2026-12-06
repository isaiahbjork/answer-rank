import { gunzipSync } from "node:zlib";
import { AUDIT_UA } from "./bots.ts";

export interface Fetched {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  text: string;
  ms: number;
  error?: string;
}

export type Fetcher = (url: string, userAgent?: string) => Promise<Fetched>;

/** GET with redirects followed, a timeout, and network errors reported as status 0 instead of thrown. */
export function httpFetcher(
  opts: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {},
): Fetcher {
  const doFetch = opts.fetch ?? fetch;
  return async (url, userAgent = AUDIT_UA) => {
    const started = Date.now();
    try {
      const res = await doFetch(url, {
        headers: {
          "user-agent": userAgent,
          accept: "text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.5",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      });
      const bytes = new Uint8Array(await res.arrayBuffer());
      // A .xml.gz sitemap arrives as a gzip file, not gzip transfer encoding, so it is unpacked here.
      const body = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
      const text = new TextDecoder().decode(body.slice(0, opts.maxBytes ?? 5_000_000));
      return {
        url,
        finalUrl: res.url || url,
        status: res.status,
        headers: Object.fromEntries([...res.headers].map(([k, v]) => [k.toLowerCase(), v])),
        text,
        ms: Date.now() - started,
      };
    } catch (e) {
      return {
        url,
        finalUrl: url,
        status: 0,
        headers: {},
        text: "",
        ms: Date.now() - started,
        error: (e as Error).message,
      };
    }
  };
}
