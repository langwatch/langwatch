import { parseProcessConfig } from "@langwatch/config";
/**
 * Which ClickHouse statements get a span, against a real tracer provider.
 * @see specs/ops/clickhouse-statement-tracing.feature
 */
import {
  installTestTracing,
  type InstalledTestTracing,
} from "@langwatch/observability/trace/testing";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clickHouseStatementTracer,
  SLOW_STATEMENT_MS,
  VERY_SLOW_STATEMENT_MS,
} from "../clickhouse-statement-spans.ts";
import { storesOwner } from "../config-owner.ts";

const exporter = new InMemorySpanExporter();
let tracing: InstalledTestTracing;

beforeAll(() => {
  tracing = installTestTracing({
    provider: new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  exporter.reset();
});

afterAll(() => tracing.uninstall());

const spans = () => exporter.getFinishedSpans();

describe("given fast statements", () => {
  /** @scenario "Fast statements get a span at a share" */
  it("checks one in a hundred gets a span by default, which states the share", () => {
    let turn = 0;
    const tracer = clickHouseStatementTracer({ random: () => (turn++ % 100) / 100 });

    for (let sent = 0; sent < 100; sent += 1) tracer.startSpan("clickhouse.query").end();

    expect(spans()).toHaveLength(1);
    expect(spans()[0]?.attributes).toEqual({ "langwatch.clickhouse.span_share": 0.01 });
    expect(spans()[0]?.kind).toBe(SpanKind.CLIENT);
  });

  it("checks a share of 0 gives none a span, and a share of 1 every one", () => {
    clickHouseStatementTracer({ fastShare: 0, random: () => 0 })
      .startSpan("a")
      .end();
    clickHouseStatementTracer({ fastShare: 1, random: () => 0.999 })
      .startSpan("b")
      .end();

    expect(spans().map((span) => span.name)).toEqual(["b"]);
  });
});

describe("given statements that take a second", () => {
  const keptOfHundred = ({ fastShare }: { fastShare?: number }) => {
    let turn = 0;
    const tracer = clickHouseStatementTracer({ fastShare, random: () => (turn++ % 100) / 100 });
    const clock = vi.spyOn(performance, "now");
    for (let sent = 0; sent < 100; sent += 1) {
      clock.mockReturnValue(5_000);
      const span = tracer.startSpan("clickhouse.insert");
      clock.mockReturnValue(5_000 + SLOW_STATEMENT_MS);
      span.end();
    }
    return spans().map(({ attributes }) => attributes["langwatch.clickhouse.span_share"]);
  };

  /** @scenario "Slow statements get a span at a higher share" */
  it("checks one in ten gets a span, which states that share", () => {
    expect(keptOfHundred({})).toEqual(Array.from({ length: 10 }, () => 0.1));
  });

  /** @scenario "Slow statements get a span at a higher share" */
  it("checks they are never kept at less than the fast ones", () => {
    expect(keptOfHundred({ fastShare: 0.2 })).toEqual(Array.from({ length: 20 }, () => 0.2));
  });
});

describe("given a share of 0 for fast statements", () => {
  const tracer = clickHouseStatementTracer({ fastShare: 0 });

  /** @scenario "A very slow or failed statement always gets a span" */
  it("checks a very slow one gets a span in its request's trace, as long as it took", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);

    const request = trace.getTracer("test").startActiveSpan("request", (parent) => {
      const span = tracer.startSpan("clickhouse.query");
      span.setAttribute("db.sql.table", "trace_summaries");
      clock.mockReturnValue(5_000 + VERY_SLOW_STATEMENT_MS);
      span.end();
      parent.end();
      return parent.spanContext();
    });

    const [verySlow] = spans();
    expect(verySlow?.parentSpanContext?.spanId).toBe(request.spanId);
    expect(verySlow?.attributes).toEqual({ "db.sql.table": "trace_summaries" });
    expect(verySlow?.duration).toEqual([10, 0]);
  });

  it("checks a failed one gets a span with its class and code", () => {
    const span = tracer.startSpan("clickhouse.insert");
    span.recordError({ name: "ClickHouseError", code: "241" });
    span.end();

    expect(spans()).toHaveLength(1);
    expect(spans()[0]?.status).toEqual({ code: SpanStatusCode.ERROR, message: "ClickHouseError" });
    expect(spans()[0]?.attributes).toEqual({
      "error.type": "241",
      "db.response.status_code": "241",
    });
  });
});

describe("given CLICKHOUSE_FAST_STATEMENT_TRACE_SHARE", () => {
  const share = (value: string | undefined) =>
    parseProcessConfig({
      owners: [storesOwner],
      environment: { CLICKHOUSE_FAST_STATEMENT_TRACE_SHARE: value },
    }).stores.clickhouseFastStatementTraceShare;

  /** @scenario "The share of fast statements is a setting" */
  it("checks it is read as a share, 0.01 when unset or blank, and refused out of range", () => {
    expect([share("0.2"), share("0"), share("1")]).toEqual([0.2, 0, 1]);
    expect([share(undefined), share(" ")]).toEqual([0.01, 0.01]);
    expect(() => share("5")).toThrow("CLICKHOUSE_FAST_STATEMENT_TRACE_SHARE");
  });
});
