import { EngineError, isAccountProblem, type Exchange } from "./types.ts";

export type Fetch = typeof fetch;

interface PostOptions {
  fetch?: Fetch;
  timeoutMs?: number;
  retries?: number;
  /** Provider name for error messages. */
  provider: string;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

function providerMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const b = body as Record<string, unknown>;
  const err = b.error;
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string")
    return (err as { message: string }).message;
  if (typeof b.message === "string") return b.message;
  if (typeof b.detail === "string") return b.detail;
  return undefined;
}

/**
 * POST JSON and return the exchange. Retries 408/409/429/5xx with backoff (honouring retry-after),
 * and turns everything else into an EngineError that says what the provider said.
 * Headers are passed separately so they never land in the recorded exchange.
 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: PostOptions,
): Promise<Exchange> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const retries = opts.retries ?? 4;
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
      });
    } catch (e) {
      if (attempt < retries) {
        await sleep(2 ** attempt * 1000);
        continue;
      }
      throw new EngineError(`${opts.provider}: request failed: ${(e as Error).message}`, undefined, true);
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { non_json_body: text.slice(0, 500) };
    }
    if (res.ok) return { request: body, response: json, status: res.status, ms: Date.now() - started };
    const said = providerMessage(json);
    if (RETRYABLE.has(res.status) && attempt < retries && !isAccountProblem(said ?? "")) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 2 ** attempt * 1000);
      continue;
    }
    const hint =
      res.status === 401 || res.status === 403
        ? " Check the API key for this engine."
        : res.status === 404
          ? " Check the model name in the study file."
          : "";
    throw new EngineError(
      `${opts.provider} returned HTTP ${res.status}${said ? `: ${said}` : ""}.${hint}`,
      res.status,
      RETRYABLE.has(res.status),
    );
  }
}

export function requireKey(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = env[name]?.trim();
  if (!key)
    throw new EngineError(
      `${name} is not set. Put it in .env or the environment to use this engine.`,
      undefined,
      false,
      true,
    );
  return key;
}
