import {
  StaffTraceStoreUnavailableError,
  type StaffTraceStoreFailure,
} from "@langwatch/staff-access-contract";

import {
  seriesOfMetrics,
  spansOfSearch,
  spansOfTrace,
  tagsOfAnswer,
} from "../../features/traces/rules/tempo-answer.rules.ts";
import type { TempoChannel, TempoSeries, TempoSpans, TempoTag } from "../tempo.channel.ts";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Tempo's HTTP query API. The address is the deployment's alone, no redirect is followed, and an
 * answer is read up to a byte cap inside the one timeout.
 */
export class HttpTempoChannel implements TempoChannel {
  private constructor(
    private readonly endpoint: string,
    private readonly timeoutMs: number,
    private readonly maxBytes: number,
  ) {}

  static create({
    endpoint,
    timeoutMs = TIMEOUT_MS,
    maxBytes = MAX_BYTES,
  }: {
    endpoint: string;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpTempoChannel {
    return new HttpTempoChannel(endpoint.replace(/\/+$/, ""), timeoutMs, maxBytes);
  }

  async search(input: Parameters<TempoChannel["search"]>[0]): Promise<TempoSpans> {
    const answer = await this.read("/api/search", {
      q: input.q,
      start: input.startSeconds,
      end: input.endSeconds,
      limit: input.limit,
      spss: input.spansPerTrace,
    });
    return this.understood(() => spansOfSearch({ answer, limit: input.limit }));
  }

  async findTrace(input: Parameters<TempoChannel["findTrace"]>[0]): Promise<TempoSpans> {
    const answer = await this.read(`/api/v2/traces/${encodeURIComponent(input.traceId)}`, {
      ...(input.startSeconds === undefined ? {} : { start: input.startSeconds }),
      ...(input.endSeconds === undefined ? {} : { end: input.endSeconds }),
    });
    return this.understood(() => spansOfTrace(answer));
  }

  async queryMetrics(
    input: Parameters<TempoChannel["queryMetrics"]>[0],
  ): Promise<readonly TempoSeries[]> {
    const answer = await this.read("/api/metrics/query_range", {
      q: input.q,
      start: input.startSeconds,
      end: input.endSeconds,
      step: `${input.stepSeconds}s`,
    });
    return this.understood(() => seriesOfMetrics(answer));
  }

  async findTags(input: Parameters<TempoChannel["findTags"]>[0]): Promise<readonly TempoTag[]> {
    const answer = await this.read("/api/v2/search/tags", {
      start: input.startSeconds,
      end: input.endSeconds,
    });
    return this.understood(() => tagsOfAnswer(answer));
  }

  /** The answer's JSON; an empty object where Tempo holds nothing under the path. */
  private async read(
    path: string,
    parameters: Readonly<Record<string, string | number>>,
  ): Promise<unknown> {
    const query = new URLSearchParams(
      Object.entries(parameters).map(([name, value]) => [name, String(value)]),
    );
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.endpoint}${path}?${query.toString()}`, {
        headers: { accept: "application/json" },
        redirect: "manual",
        signal,
      });
    } catch {
      return fail(signal.aborted ? "timeout" : "unreachable");
    }
    if (response.status === 404) {
      await response.body?.cancel();
      return {};
    }
    const refusal = classifyStatus(response.status);
    if (refusal) {
      await response.body?.cancel();
      return fail(refusal);
    }
    const text = await this.textOf(response, signal);
    return this.understood(() => JSON.parse(text) as unknown);
  }

  private async textOf(response: Response, signal: AbortSignal): Promise<string> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const chunk of response.body ?? []) {
        bytes += chunk.byteLength;
        if (bytes > this.maxBytes) break;
        chunks.push(chunk);
      }
    } catch {
      return fail(signal.aborted ? "timeout" : "unreachable");
    }
    return bytes > this.maxBytes
      ? fail("too_large")
      : new TextDecoder().decode(Buffer.concat(chunks));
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

function fail(reason: StaffTraceStoreFailure): never {
  throw new StaffTraceStoreUnavailableError({ reason });
}
