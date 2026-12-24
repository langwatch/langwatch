/**
 * Tempo's HTTP query API over a real socket, holding spans in memory. It evaluates the TraceQL
 * it receives, so a query that forgot a condition answers too much.
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  groupedBy,
  plainOf,
  seriesOf,
  type Stored,
  storedOf,
  traceQlProgramOf,
  type TraceQlSpan,
} from "./fake-traceql.ts";

export type StoredSpan = TraceQlSpan &
  Readonly<{
    statusMessage?: string;
    /** Fields written over the span's own in the answer, to play a span no reader can take. */
    over?: Readonly<Record<string, unknown>>;
    events?: readonly Readonly<{ name: string; attributes: Readonly<Record<string, string>> }>[];
  }>;

type Answering = (response: ServerResponse, url: URL) => void;

export class FakeTempo {
  readonly asked: URL[] = [];
  readonly spans: StoredSpan[] = [];
  /** Answers instead of the spans, to play a store that fails. */
  answering: Answering | undefined;
  /** Answers a metrics query instead of the spans. */
  series: unknown[] | undefined;
  /** Whether a trace and a metrics query say they were cut at Tempo's own limit. */
  isPartial = false;
  /** Requests whose caller went away before they were answered. */
  dropped = 0;
  tags: { name: string; tags: string[] }[] = [];
  readonly #server: Server;

  private constructor() {
    this.#server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://tempo.test");
      this.asked.push(url);
      response.on("close", () => {
        if (!response.writableFinished) this.dropped += 1;
      });
      if (this.answering) return this.answering(response, url);
      return this.answer(url, response);
    });
  }

  static async start(): Promise<FakeTempo> {
    const fake = new FakeTempo();
    await new Promise<void>((listening) => fake.#server.listen(0, "127.0.0.1", listening));
    return fake;
  }

  get endpoint(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((stopped) => this.#server.close(() => stopped()));
  }

  private answer(url: URL, response: ServerResponse): void {
    const traceId = /^\/api\/v2\/traces\/([0-9a-f]+)$/.exec(url.pathname)?.[1];
    if (traceId !== undefined) return this.answerTrace(traceId, response);
    if (url.pathname === "/api/search") return this.answerSearch(url, response);
    if (url.pathname === "/api/metrics/query_range") return this.answerMetrics(url, response);
    if (url.pathname === "/api/v2/search/tags") return json(response, { scopes: this.tags });
    response.writeHead(404).end();
  }

  /** Whether a trace runs in the asked window; Tempo searches whole traces. */
  private overlaps({ trace, url }: { trace: readonly StoredSpan[]; url: URL }): boolean {
    const start = Number(url.searchParams.get("start") ?? 0) * 1000;
    const end = Number(url.searchParams.get("end") ?? Number.MAX_SAFE_INTEGER) * 1000;
    return trace.some(
      (span) => span.startMs <= end && span.startMs + (span.durationMs ?? 5) >= start,
    );
  }

  /** The spans that start in the asked window, all of them where none is asked. */
  private spansIn(url: URL): StoredSpan[] {
    const start = Number(url.searchParams.get("start") ?? 0) * 1000;
    const end = Number(url.searchParams.get("end") ?? Number.MAX_SAFE_INTEGER) * 1000;
    return this.spans.filter(({ startMs }) => startMs >= start && startMs < end);
  }

  private answerSearch(url: URL, response: ServerResponse): void {
    const program = traceQlProgramOf(url.searchParams.get("q") ?? "");
    const spansPerTrace = Number(url.searchParams.get("spss"));
    const attributesOf = (span: TraceQlSpan) =>
      program.selected
        .filter((field) => field !== "name")
        .map((field) => ({
          key: field.replace(/^(span|resource)?\./, ""),
          value: anyValueOf(plainOf({ span, field }) ?? storedOf({ span, field }) ?? "nil"),
        }));
    const found = groupedBy(this.spans, (span) => span.traceId)
      .filter((trace) => this.overlaps({ trace, url }))
      .map((trace) => program.groupsOf(trace))
      .filter((groups) => groups.length > 0)
      .slice(0, Number(url.searchParams.get("limit")));
    json(response, {
      traces: found.map((groups) => ({
        traceID: (groups[0]?.[0]?.traceId ?? "").replace(/^0+/, ""),
        rootServiceName: "root of another organization",
        rootTraceName: "GET /globex-secret",
        spanSets: groups.map((spans) => ({
          matched: spans.length,
          spans: spans.slice(0, spansPerTrace).map((span) => ({
            spanID: span.spanId,
            name: span.name,
            startTimeUnixNano: nanosOf(span.startMs),
            durationNanos: nanosOf(span.durationMs ?? 5),
            attributes: attributesOf(span),
            ...overOf(span),
          })),
        })),
      })),
      metrics: { inspectedBytes: "1" },
    });
  }

  private answerMetrics(url: URL, response: ServerResponse): void {
    if (this.series) return json(response, { series: this.series, ...this.status() });
    const program = traceQlProgramOf(url.searchParams.get("q") ?? "");
    const stepSeconds = Number.parseFloat(url.searchParams.get("step") ?? "60");
    const traces = groupedBy(this.spansIn(url), (span) => span.traceId);
    json(response, {
      ...this.status(),
      series: seriesOf({ program, traces, stepSeconds }).map(({ labels, points }) => ({
        labels: Object.entries(labels).map(([key, value]) => ({
          key,
          value: anyValueOf(value ?? "nil"),
        })),
        samples: [...points].map(([timestampMs, value]) => ({
          timestampMs: String(timestampMs),
          value,
        })),
      })),
    });
  }

  private status() {
    return this.isPartial ? { status: "PARTIAL", message: "olivia@acme.test" } : {};
  }

  private answerTrace(traceId: string, response: ServerResponse): void {
    const spans = this.spans.filter((span) => span.traceId === traceId);
    const byService = groupedBy(spans, resourceOf);
    json(response, {
      ...this.status(),
      trace: {
        resourceSpans: byService.map((own) => ({
          resource: { attributes: resourceAttributesOf(own) },
          scopeSpans: [{ spans: own.map((span) => otlpSpanOf(span)) }],
        })),
      },
    });
  }
}

const overOf = (span: TraceQlSpan): Readonly<Record<string, unknown>> =>
  "over" in span ? ((span as StoredSpan).over ?? {}) : {};

/** The spans as an exporter sends them, which writes ids in hex and codes as numbers. */
export function otlpRequestsOf(spans: readonly StoredSpan[]) {
  const codes = { unset: 0, ok: 1, error: 2 };
  return groupedBy(spans, resourceOf).map((own) => ({
    resourceSpans: [
      {
        resource: { attributes: resourceAttributesOf(own) },
        scopeSpans: [
          {
            spans: own.map((span) => ({
              ...otlpSpanOf(span, (hex) => hex),
              status: { code: codes[span.status ?? "unset"] },
            })),
          },
        ],
      },
    ],
  }));
}

const resourceOf = (span: TraceQlSpan): string => span.service + JSON.stringify(span.resource);
const resourceAttributesOf = ([span]: readonly TraceQlSpan[]) =>
  keyValuesOf({ "service.name": span?.service ?? "", ...span?.resource });

/** Ids as Tempo's JSON writes them: base64. */
const base64Of = (hex: string) => Buffer.from(hex, "hex").toString("base64");
const nanosOf = (ms: number) => `${Math.round(ms * 1000)}000`;

function otlpSpanOf(span: StoredSpan, idOf: (hex: string) => string = base64Of) {
  return {
    traceId: idOf(span.traceId),
    spanId: idOf(span.spanId),
    ...(span.parentId ? { parentSpanId: idOf(span.parentId) } : {}),
    name: span.name,
    startTimeUnixNano: nanosOf(span.startMs),
    endTimeUnixNano: nanosOf(span.startMs + (span.durationMs ?? 5)),
    attributes: keyValuesOf(span.attributes ?? {}),
    status: {
      ...(span.status ? { code: `STATUS_CODE_${span.status.toUpperCase()}` } : {}),
      ...(span.statusMessage ? { message: span.statusMessage } : {}),
    },
    events: (span.events ?? []).map((event) => ({
      name: event.name,
      attributes: keyValuesOf(event.attributes),
    })),
    ...span.over,
  };
}

function keyValuesOf(attributes: Readonly<Record<string, Stored>>) {
  return Object.entries(attributes).map(([key, value]) => ({ key, value: anyValueOf(value) }));
}

function anyValueOf(value: Stored) {
  if (typeof value === "object") {
    return { arrayValue: { values: value.map((stringValue) => ({ stringValue })) } };
  }
  if (typeof value === "number") return { intValue: String(value) };
  return typeof value === "boolean" ? { boolValue: value } : { stringValue: value };
}

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
}
