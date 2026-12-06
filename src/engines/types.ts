import type { EngineId, Prompt } from "../config.ts";

/** A page the engine retrieved while answering (where the API exposes them). */
export interface Source {
  url: string;
  title?: string;
  domain: string;
}

/** A source the answer text points at: an inline citation or a footnote. */
export interface Citation extends Source {
  /** The answer text the citation supports, when the API says. */
  citedText?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  searches: number;
  /** Null when the provider's response carries no price and we keep no price table for that model. */
  costUsd: number | null;
}

/** What every engine's raw response is reduced to. Everything downstream reads only this. */
export interface Answer {
  text: string;
  citations: Citation[];
  sources: Source[];
  searches: string[];
  usage: Usage;
  /** The model that served the request, as the response names it. */
  model: string;
  stopReason: string | null;
}

/** One HTTP request and its response body, exactly as sent and received (minus credentials). */
export interface Exchange {
  request: unknown;
  response: unknown;
  status: number;
  ms: number;
}

export interface Engine {
  id: EngineId;
  model: string;
  /** Ask one question once. Returns every exchange it took (a paused turn is continued). */
  ask(prompt: Prompt): Promise<Exchange[]>;
  /** Pure: reduce recorded exchanges to an Answer. Replay calls this without a network. */
  parse(exchanges: Exchange[]): Answer;
  /** A deliberately high estimate of one answer's cost, checked against the run's cap before it starts. */
  worstCaseUsd: number;
}

export class EngineError extends Error {
  override name = "EngineError";
  readonly status: number | undefined;
  readonly retryable: boolean;
  /** Requests that completed before the failure: they were billed, so the run still records them. */
  exchanges: Exchange[] = [];
  constructor(message: string, status?: number, retryable = false) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
  /** Bad key, no access, unknown model: every later request would fail the same way. */
  get fatal(): boolean {
    return this.status === 401 || this.status === 403 || this.status === 404;
  }
}
