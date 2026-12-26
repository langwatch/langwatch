/**
 * Span and metric emission for a statement, against narrow ports so the
 * package stays dependency-free. Deliberately does NOT record the statement
 * text or parameters, since neither is redacted and could leak ids or literals.
 */

import { nowInstant } from "@langwatch/time";

import type { InsertRequest, QueryRequest, QueryResult } from "./query.ts";
import { quietly } from "./resilience.ts";

/**
 * A failure, reduced to what is safe to ship — never the raw error, since a
 * ClickHouse server error embeds the failing statement in its message. The
 * class and the server's error code are enough to group and alert on.
 */
export interface QueryErrorDescriptor {
  name: string;
  code?: string | undefined;
  status?: number | undefined;
}

export interface Span {
  setAttribute(key: string, value: string | number | boolean): void;
  recordError(error: QueryErrorDescriptor): void;
  end(): void;
}

/** Strips a failure down to {@link QueryErrorDescriptor}. Never the message. */
export function describeQueryError(error: unknown): QueryErrorDescriptor {
  if (typeof error !== "object" || error === null) {
    return { name: typeof error };
  }
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    statusCode?: unknown;
    status?: unknown;
  };
  const status = candidate.statusCode ?? candidate.status;
  return {
    name: typeof candidate.name === "string" ? candidate.name : "Error",
    ...(typeof candidate.code === "string" ? { code: candidate.code } : {}),
    ...(typeof status === "number" ? { status } : {}),
  };
}

export interface Tracer {
  startSpan(name: string): Span;
}

export interface QueryOutcome {
  request: QueryRequest;
  durationMs: number;
  error?: unknown;
  rowCount?: number | undefined;
}

export interface TraceOptions {
  tracer: Tracer;
  /** Defaults to `clickhouse.query`. */
  spanName?: string | undefined;
  /** Called on every completion, success or failure. For counters. */
  onComplete?: ((outcome: QueryOutcome) => void) | undefined;
  /** Injectable so a test can assert an exact duration. */
  now?: (() => number) | undefined;
}

export const SPAN_ATTRIBUTES = {
  system: "db.system",
  table: "db.sql.table",
  operation: "db.operation",
  tenant: "langwatch.tenant_id",
  skipTenantCheck: "langwatch.skip_tenant_check",
  rows: "db.response.returned_rows",
  bytesRead: "db.response.read_bytes",
  batchSize: "db.operation.batch.size",
  server: "server.address",
  target: "langwatch.clickhouse.target",
} as const;

/** The server a statement goes to: `shared`, or the organisation whose own server it is. */
export interface StatementPlace {
  target: string;
  /** The host name alone: the endpoint's URL carries a login. */
  serverAddress?: string | undefined;
}

/** What a write's span says about it: never the statement or the rows. */
export type TracedWrite = Pick<InsertRequest, "tenantId" | "SKIP_TENANT_CHECK"> & {
  table?: string | undefined;
  rowCount?: number | undefined;
};

/**
 * Records one span per statement. Runs *outside* the concurrency limiter so
 * queueing latency falls inside the span, and every tracer call is wrapped
 * in `quietly` — a broken tracer must never fail an otherwise-good query.
 */
export class QueryTracer {
  private readonly tracer: Tracer;
  private readonly spanName: string;
  private readonly onComplete: TraceOptions["onComplete"];
  private readonly now: () => number;

  constructor({
    tracer,
    spanName = "clickhouse.query",
    onComplete,
    now = () => nowInstant().epochMilliseconds,
  }: TraceOptions) {
    this.tracer = tracer;
    this.spanName = spanName;
    this.onComplete = onComplete;
    this.now = now;
  }

  /** Run `task` inside a span describing `request`. */
  async trace<Row>({
    request,
    place,
    task,
  }: {
    request: QueryRequest;
    place?: StatementPlace | undefined;
    task: () => Promise<QueryResult<Row>>;
  }): Promise<QueryResult<Row>> {
    const startedAt = this.now();
    return this.spanned({
      name: this.spanName,
      operation: request.kind ?? "read",
      statement: request,
      place,
      task,
      onSuccess: ({ span, result }) => {
        span?.setAttribute(SPAN_ATTRIBUTES.rows, result.rows.length);
        if (result.stats?.bytesRead !== undefined) {
          span?.setAttribute(SPAN_ATTRIBUTES.bytesRead, result.stats.bytesRead);
        }
        this.onComplete?.({
          request,
          durationMs: this.now() - startedAt,
          rowCount: result.rows.length,
        });
      },
      onFailure: (error) =>
        this.onComplete?.({ request, durationMs: this.now() - startedAt, error }),
    });
  }

  /** Run an insert or a command, which answers no rows, inside a span describing it. */
  async traceWrite({
    operation,
    write,
    place,
    task,
  }: {
    operation: "insert" | "command";
    write: TracedWrite;
    place?: StatementPlace | undefined;
    task: () => Promise<void>;
  }): Promise<void> {
    return this.spanned({
      name: `clickhouse.${operation}`,
      operation,
      statement: write,
      place,
      task,
    });
  }

  private async spanned<Result>({
    name,
    operation,
    statement,
    place,
    task,
    onSuccess,
    onFailure,
  }: {
    name: string;
    operation: string;
    statement: TracedWrite;
    place: StatementPlace | undefined;
    task: () => Promise<Result>;
    onSuccess?: ((input: { span: Span | undefined; result: Result }) => void) | undefined;
    onFailure?: ((error: unknown) => void) | undefined;
  }): Promise<Result> {
    let span: Span | undefined;
    quietly(() => {
      span = this.tracer.startSpan(name);
    });
    quietly(() => {
      if (span !== undefined) describeStatement({ span, operation, statement, place });
    });

    try {
      const result = await task();
      quietly(() => onSuccess?.({ span, result }));
      return result;
    } catch (error) {
      quietly(() => {
        span?.recordError(describeQueryError(error));
        onFailure?.(error);
      });
      throw error;
    } finally {
      quietly(() => span?.end());
    }
  }
}

function describeStatement({
  span,
  operation,
  statement,
  place,
}: {
  span: Span;
  operation: string;
  statement: TracedWrite;
  place: StatementPlace | undefined;
}): void {
  span.setAttribute(SPAN_ATTRIBUTES.system, "clickhouse");
  span.setAttribute(SPAN_ATTRIBUTES.tenant, statement.tenantId);
  span.setAttribute(SPAN_ATTRIBUTES.operation, operation);
  if (statement.table !== undefined) span.setAttribute(SPAN_ATTRIBUTES.table, statement.table);
  // Known before the statement runs, so a failed insert says its size too.
  if (statement.rowCount !== undefined) {
    span.setAttribute(SPAN_ATTRIBUTES.batchSize, statement.rowCount);
  }
  if (place !== undefined) span.setAttribute(SPAN_ATTRIBUTES.target, place.target);
  if (place?.serverAddress !== undefined) {
    span.setAttribute(SPAN_ATTRIBUTES.server, place.serverAddress);
  }
  // Recorded so an audit can find every statement that skipped the tenant predicate.
  if (statement.SKIP_TENANT_CHECK === true) {
    span.setAttribute(SPAN_ATTRIBUTES.skipTenantCheck, true);
  }
}
