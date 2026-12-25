/**
 * ClickHouse statement spans, on the process's own tracer. A failed or very slow statement always
 * gets a span. The others get it at a share: an insert waits for its server's buffer, so about one
 * statement in four takes over a second and a span for each would crowd out the rest.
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

/** From this duration on, a statement gets its span at the slow share. */
export const SLOW_STATEMENT_MS = 1_000;

/** From this duration on, a statement always gets its span. */
export const VERY_SLOW_STATEMENT_MS = 10_000;

/** Share of the slow statements that get a span, or the fast ones' share where that is higher. */
export const SLOW_STATEMENT_TRACE_SHARE = 0.1;

/** Share of the fast statements that get a span when the deployment names none. */
export const DEFAULT_FAST_STATEMENT_TRACE_SHARE = 0.01;

/** On a span kept at a share: that share, so a reader can scale a count. */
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
    const share = this.failure === undefined ? shareOf({ durationMs, fastShare }) : 1;
    if (random() >= share) return;

    const span = trace.getTracer("langwatch.clickhouse").startSpan(
      name,
      {
        kind: SpanKind.CLIENT,
        startTime: startedAt,
        attributes: {
          ...this.attributes,
          ...(share === 1 ? {} : { [SPAN_SHARE_ATTRIBUTE]: share }),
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

function shareOf({ durationMs, fastShare }: { durationMs: number; fastShare: number }): number {
  if (durationMs >= VERY_SLOW_STATEMENT_MS) return 1;
  if (durationMs >= SLOW_STATEMENT_MS) return Math.max(fastShare, SLOW_STATEMENT_TRACE_SHARE);
  return fastShare;
}

/** The failure's class and server code alone: its message may repeat the statement. */
function failureAttributes(failure: QueryErrorDescriptor | undefined): Attributes {
  if (failure === undefined) return {};
  return {
    "error.type": failure.code ?? failure.name,
    ...(failure.code === undefined ? {} : { "db.response.status_code": failure.code }),
  };
}
