import {
  STAFF_ACCESS_TRACE_LIMITS,
  StaffTraceStoreUnavailableError,
  StaffTraceTooLargeError,
  type StaffTraceStoreFailure,
} from "@langwatch/staff-access-contract";

import {
  metricsOfAnswer,
  spansOfSearch,
  spansOfTrace,
  tagsOfAnswer,
} from "../../features/traces/rules/tempo-answer.rules.ts";
import type { TempoChannel, TempoMetrics, TempoSpans, TempoTag } from "../tempo.channel.ts";

const TOO_LARGE = 422;

/**
 * Tempo's HTTP query API. The address is the deployment's alone, no redirect is followed, and an
 * answer is read up to a byte cap inside the one timeout.
 */
export class HttpTempoChannel implements TempoChannel {
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  private constructor(settings: { endpoint: string; timeoutMs: number; maxBytes: number }) {
    this.endpoint = settings.endpoint.replace(/\/+$/, "");
    this.timeoutMs = settings.timeoutMs;
    this.maxBytes = settings.maxBytes;
  }

  static create({
    endpoint,
    timeoutMs = STAFF_ACCESS_TRACE_LIMITS.timeoutMs,
    maxBytes = STAFF_ACCESS_TRACE_LIMITS.maxBytes,
  }: {
    endpoint: string;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpTempoChannel {
    return new HttpTempoChannel({ endpoint, timeoutMs, maxBytes });
  }

  async search(input: Parameters<TempoChannel["search"]>[0]): Promise<TempoSpans> {
    const answer = await this.read({
      path: "/api/search",
      signal: input.signal,
      parameters: {
        q: input.q,
        start: input.startSeconds,
        end: input.endSeconds,
        limit: input.limit,
        spss: input.spansPerTrace,
      },
    });
    return this.understood(() => spansOfSearch(answer));
  }

  async findTrace(input: Parameters<TempoChannel["findTrace"]>[0]): Promise<TempoSpans> {
    const answer = await this.read({
      path: `/api/v2/traces/${encodeURIComponent(input.traceId)}`,
      isAbsenceEmpty: true,
      signal: input.signal,
      parameters: {
        ...(input.startSeconds === undefined ? {} : { start: input.startSeconds }),
        ...(input.endSeconds === undefined ? {} : { end: input.endSeconds }),
      },
    });
    return this.understood(() => spansOfTrace(answer));
  }

  async queryMetrics(input: Parameters<TempoChannel["queryMetrics"]>[0]): Promise<TempoMetrics> {
    const answer = await this.read({
      path: "/api/metrics/query_range",
      signal: input.signal,
      parameters: {
        q: input.q,
        start: input.startSeconds,
        end: input.endSeconds,
        step: `${input.stepSeconds}s`,
      },
    });
    return this.understood(() => metricsOfAnswer(answer));
  }

  async findTags(input: Parameters<TempoChannel["findTags"]>[0]): Promise<readonly TempoTag[]> {
    const answer = await this.read({
      path: "/api/v2/search/tags",
      signal: input.signal,
      parameters: {
        start: input.startSeconds,
        end: input.endSeconds,
      },
    });
    return this.understood(() => tagsOfAnswer(answer));
  }

  /** The answer's JSON; with `isAbsenceEmpty`, an empty object where Tempo holds no such thing. */
  private async read({
    path,
    parameters,
    isAbsenceEmpty = false,
    signal: caller,
  }: {
    path: string;
    parameters: Readonly<Record<string, string | number>>;
    isAbsenceEmpty?: boolean;
    signal?: AbortSignal | undefined;
  }): Promise<unknown> {
    const query = new URLSearchParams(
      Object.entries(parameters).map(([name, value]) => [name, String(value)]),
    );
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
    const stopped = () => fail(caller?.aborted ? "cancelled" : stopOf(timeout));
    let response: Response;
    try {
      response = await fetch(`${this.endpoint}${path}?${query.toString()}`, {
        headers: { accept: "application/json" },
        redirect: "manual",
        signal,
      });
    } catch {
      return stopped();
    }
    if (response.status === 404 && isAbsenceEmpty) {
      await response.body?.cancel().catch(() => undefined);
      return {};
    }
    const refusal = classifyStatus(response.status);
    if (refusal) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === TOO_LARGE) return this.tooLarge();
      return fail(refusal);
    }
    const text = await this.textOf({ response, stopped });
    return this.understood(() => JSON.parse(text) as unknown);
  }

  private async textOf({
    response,
    stopped,
  }: {
    response: Response;
    stopped: () => never;
  }): Promise<string> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const chunk of response.body ?? []) {
        bytes += chunk.byteLength;
        if (bytes > this.maxBytes) break;
        chunks.push(chunk);
      }
    } catch {
      return stopped();
    }
    return bytes > this.maxBytes
      ? this.tooLarge()
      : new TextDecoder().decode(Buffer.concat(chunks));
  }

  private tooLarge(): never {
    throw new StaffTraceTooLargeError({ maxBytes: this.maxBytes });
  }

  /** An answer of another shape fails by reason; what it held is never passed on. */
  private understood<Answer>(read: () => Answer): Answer {
    try {
      return read();
    } catch {
      return fail("unreadable");
    }
  }
}

function classifyStatus(status: number): StaffTraceStoreFailure | undefined {
  if (status >= 300 && status < 400) return "redirected";
  if (status >= 400 && status < 500) return "refused";
  return status >= 200 && status < 300 ? undefined : "failed";
}

const stopOf = (timeout: AbortSignal): StaffTraceStoreFailure =>
  timeout.aborted ? "timeout" : "unreachable";

function fail(reason: StaffTraceStoreFailure): never {
  throw new StaffTraceStoreUnavailableError({ reason });
}
