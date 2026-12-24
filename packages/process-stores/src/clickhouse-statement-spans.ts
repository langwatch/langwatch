/**
 * ClickHouse statement spans, on the process's own tracer. A slow or failed statement always gets
 * a span. A fast one gets it at a share, because fast statements are most of what a process sends.
 * @see specs/ops/clickhouse-statement-tracing.feature
 */
import type { QueryErrorDescriptor, Span, Tracer } from "@langwatch/clickhouse-client";
import { nowInstant } from "@langwatch/time";
import {
  type Attributes,
  type Context,
  context,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";

/** From this duration on, a statement always gets its span. */
export const SLOW_STATEMENT_MS = 1_000;

/** Share of the fast statements that get a span when the deployment names none. */
export const DEFAULT_FAST_STATEMENT_TRACE_SHARE = 0.01;

/** On a fast statement's span: the share it was kept at, so a reader can scale a count. */
export const SPAN_SHARE_ATTRIBUTE = "langwatch.clickhouse.span_share";

export function clickHouseStatementTracer({
  fastShare = DEFAULT_FAST_STATEMENT_TRACE_SHARE,
  random = Math.random,
}: {
  fastShare?: number | undefined;
  random?: (() => number) | undefined;
}): Tracer {
  return {
    startSpan: (name) =>
      new StatementSpan({
        name,
        fastShare,
        random,
        parent: context.active(),
        startedAt: nowInstant().epochMilliseconds,
        startedTick: performance.now(),
      }),
  };
}

interface StatementSpanStart {
  name: string;
  fastShare: number;
  random: () => number;
  parent: Context;
  startedAt: number;
  startedTick: number;
}

/** Collects what the statement says about itself, and creates the span only once it is kept. */
class StatementSpan implements Span {
  private readonly attributes: Attributes = {};
  private failure: QueryErrorDescriptor | undefined;

  constructor(private readonly start: StatementSpanStart) {}

  setAttribute(key: string, value: string | number | boolean): void {
    this.attributes[key] = value;
  }

  recordError(error: QueryErrorDescriptor): void {
    this.failure = error;
  }

  end(): void {
    const { name, fastShare, random, parent, startedAt, startedTick } = this.start;
    const durationMs = performance.now() - startedTick;
    const alwaysKept = this.failure !== undefined || durationMs >= SLOW_STATEMENT_MS;
    if (!alwaysKept && random() >= fastShare) return;

    const span = trace.getTracer("langwatch.clickhouse").startSpan(
      name,
      {
        kind: SpanKind.CLIENT,
        startTime: startedAt,
        attributes: {
          ...this.attributes,
          ...(alwaysKept ? {} : { [SPAN_SHARE_ATTRIBUTE]: fastShare }),
          ...failureAttributes(this.failure),
        },
      },
      parent,
    );
    if (this.failure !== undefined) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: this.failure.name });
    }
    span.end(startedAt + durationMs);
  }
}

/** The failure's class and server code alone: its message may repeat the statement. */
function failureAttributes(failure: QueryErrorDescriptor | undefined): Attributes {
  if (failure === undefined) return {};
  return {
    "error.type": failure.code ?? failure.name,
    ...(failure.code === undefined ? {} : { "db.response.status_code": failure.code }),
  };
}
