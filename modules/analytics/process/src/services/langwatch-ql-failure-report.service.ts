import type { Logger } from "@langwatch/observability";
import type { CounterHandle } from "@langwatch/observability/metrics";

import { langWatchQLFailureOutcome } from "../rules/langwatch-ql-run-telemetry.rules.ts";
import { isCallerRateLimit } from "../rules/lwql-caller-access-refusal.rules.ts";
import { hashStatement, originOfStatement } from "../rules/lwql-statement-origin.rules.ts";
import type { LangWatchQLAccessRefusalService } from "./langwatch-ql-access-refusal.service.ts";

/** One message for every built-in failure, so the log pipeline keys them all to one signature. */
const BUILT_IN_FAILURE_MESSAGE = "built-in LangWatchQL statement failed";

/** What a deployment lacks, LangWatchQL or one dataset: stable state, not a failed statement. */
const STABLE_STATE_CODES: ReadonlySet<string> = new Set([
  "lwql_not_provisioned",
  "lwql_dataset_not_on_server",
]);

/**
 * The code on the error as it reaches the door: a handled one such as `lwql_invalid_query`
 * (the engine's number rides in its `reasons`, which are never logged), or "unknown".
 */
function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" || typeof code === "number" ? String(code) : "unknown";
}

/** Whether no statement failed: the reader cancelled, or the deployment cannot run it. */
function isNoStatementFailure(error: unknown): boolean {
  if (langWatchQLFailureOutcome(error) === "aborted") return true;
  return STABLE_STATE_CODES.has(errorCodeOf(error));
}

type AccessRefusalReader = Pick<
  LangWatchQLAccessRefusalService,
  "isCallerAccessRefusal" | "isCallerOwnRefusal"
>;

/**
 * Reports a failed LangWatchQL query by who wrote it: a built-in statement is one error line
 * (never its text or values), a user-written one a count; the error code never sets the origin.
 * Skipped: the caller's own access, sent values or query volume, a cancel, a stable refusal.
 * @see specs/lwql/query-origin.feature
 */
export class LangWatchQLFailureReportService {
  private constructor(
    private readonly logger: Pick<Logger, "error">,
    private readonly failures: CounterHandle,
    private readonly accessRefusals: AccessRefusalReader,
  ) {}

  static create(options: {
    logger: Pick<Logger, "error">;
    failures: CounterHandle;
    /** The ledger the throw site writes: the same instance the LangWatchQL service marks into. */
    accessRefusals: AccessRefusalReader;
  }): LangWatchQLFailureReportService {
    return new LangWatchQLFailureReportService(
      options.logger,
      options.failures,
      options.accessRefusals,
    );
  }

  /** Runs a workbench statement; a failure is reported by its text as sent, then rethrown as is. */
  async reportingFailures<Result>({
    projectId,
    sql,
    run,
  }: {
    projectId: string;
    sql: string;
    run: () => Promise<Result>;
  }): Promise<Result> {
    try {
      return await run();
    } catch (error) {
      this.reportFailure({ projectId, sql, error });
      throw error;
    }
  }

  /** A failed statement on the workbench door: its origin is read from `sql` as sent. */
  reportFailure({
    projectId,
    sql,
    error,
  }: {
    projectId: string;
    sql: string;
    error: unknown;
  }): void {
    if (isNoStatementFailure(error) || isCallerRateLimit({ error })) return;
    if (this.accessRefusals.isCallerOwnRefusal({ error })) return;
    const origin = originOfStatement({ sql });
    this.failures.inc({ origin }, 1);
    if (origin === "user_written") return;

    this.logger.error(
      { origin, errorCode: errorCodeOf(error), projectId, statementHash: hashStatement({ sql }) },
      BUILT_IN_FAILURE_MESSAGE,
    );
  }

  /** A failed statement the server itself wrote: built in, named by its fixed `source`, no hash. */
  reportBuiltInFailure({
    projectId,
    source,
    error,
  }: {
    projectId: string;
    source: string;
    error: unknown;
  }): void {
    if (isNoStatementFailure(error) || isCallerRateLimit({ error })) return;
    if (this.accessRefusals.isCallerAccessRefusal({ error })) return;
    this.failures.inc({ origin: "built_in" }, 1);
    this.logger.error(
      { origin: "built_in", errorCode: errorCodeOf(error), projectId, source },
      BUILT_IN_FAILURE_MESSAGE,
    );
  }
}
