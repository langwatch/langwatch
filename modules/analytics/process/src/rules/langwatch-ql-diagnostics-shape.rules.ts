import type { LangWatchQLColumn, LangWatchQLStatistics } from "@langwatch/analytics-contract";
/**
 * Advisory result diagnostics — what a note can say, and what the rules read.
 *
 * The rules themselves are the `langwatch-ql-*-diagnostics` services.
 */
import type { Instant } from "@langwatch/time";

import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import type {
  AcceptedLangWatchQL,
  LangWatchQLQueryBlock,
} from "./langwatch-ql-validation-shape.rules.ts";

/**
 * Every note this API can attach to a result. A code is here because a caller would *do
 * something different* on seeing it, which is the same bar the violation codes are held to.
 */
export const LWQL_DIAGNOSTIC_CODES = [
  /** A key reading several projects got rows from more than one of them. */
  "MULTI_PROJECT_RESULT",
  /** A join repeats one dataset's rows once per row of another. */
  "POSSIBLE_FANOUT",
  /** A dataset was read with no predicate on the column that prunes it. */
  "UNBOUNDED_TIME_RANGE",
  /** A time-bucketed answer skips buckets inside the range it covers. */
  "MISSING_TIME_BUCKETS",
  /** A time-bucketed answer compares periods of unequal or unfinished coverage. */
  "INCOMPLETE_COMPARISON_PERIOD",
  /** A run was slow or read a large share of a ceiling: where its time went, and how to cut it. */
  "SLOW_QUERY",
] as const;

export type { LangWatchQLDiagnostic } from "@langwatch/analytics-contract";

/**
 * What an empty diagnostics list means, in the words the API publishes.
 */
export const LWQL_CLEAN_DIAGNOSTICS_MEANING =
  "An empty diagnostics list means no known issue was detected. It is not proof that the answer is the one you meant.";

/** Everything the rules read. */
export interface LangWatchQLDiagnosticsInput {
  /** What the validator's walk established about the submitted query. */
  readonly validation: AcceptedLangWatchQL;
  /** The LangWatchQL database every dataset name is qualified with. */
  readonly database: string;
  /** The catalog the query's tables are resolved against. */
  readonly views: readonly LangWatchQLViewDefinition[];
  readonly columns: readonly LangWatchQLColumn[];
  readonly rows: readonly Record<string, unknown>[];
  /**
   * The instant "has this bucket finished yet" is asked against. Injected rather than read from
   * the clock so that the answer is a function of its inputs — the same result at the same
   * instant always produces the same diagnostics.
   */
  readonly now: Instant;
  /** What hydration did, when the statement called an app function; absent otherwise. */
  readonly appFunctions?: LangWatchQLAppFunctionDiagnosticsInput;
  /** What ClickHouse reported, without hydration or judging; absent if it did not run. */
  readonly statistics?: LangWatchQLStatistics;
}

/** The hydration stage's own report, as the app-function diagnostics read it. */
export interface LangWatchQLAppFunctionDiagnosticsInput {
  readonly isTruncatedByBytes: boolean;
  /** The ceiling that cut it, so the caller can size the next request against it. */
  readonly maxHydratedBytes: number;
  /** Rows handed back after the cut. */
  readonly rowsReturned: number;
  readonly valueTruncations: readonly { column: string; function: string; values: number }[];
  readonly unresolvedKeys: readonly { column: string; function: string; keys: number }[];
  /** Texts the judge skipped, by reason; absent when the statement judged nothing. */
  readonly skippedJudgements?: Readonly<Record<string, number>>;
}

/** One of a block's table references, resolved to the view it names. */
export interface ResolvedTableReference {
  /** How a join condition would qualify it: its alias, or its bare name. */
  readonly qualifier: string;
  /** The name a caller writes, qualified with the LangWatchQL database. */
  readonly viewName: string;
  readonly view: LangWatchQLViewDefinition;
}

/**
 * The block's table references, resolved against the catalog. A reference the catalog does not
 * know is dropped: it can only be a dataset this service was not given, and a rule that guessed
 * at its grain would be inventing the fact it reports.
 */
export function resolveTableReferences({
  block,
  database,
  views,
}: {
  block: LangWatchQLQueryBlock;
  database: string;
  views: readonly LangWatchQLViewDefinition[];
}): ResolvedTableReference[] {
  const resolved: ResolvedTableReference[] = [];
  for (const reference of block.tables) {
    const view = views.find(
      (candidate) =>
        `${database}.${candidate.name}`.toLowerCase() === reference.table.toLowerCase(),
    );
    if (!view) {
      continue;
    }

    resolved.push({
      qualifier: reference.alias ?? view.name.toLowerCase(),
      viewName: `${database}.${view.name}`,
      view,
    });
  }

  return resolved;
}
/** A view a statement read with no condition on its time column. */
export interface UnboundedTimeRead {
  readonly viewName: string;
  readonly view: LangWatchQLViewDefinition;
  readonly timeColumn: string;
}

/**
 * Every view the statement read with no condition on its time column, once each. A view with
 * no time column has nothing to bound a scan on, so it is never reported.
 */
export function unboundedTimeReads({
  validation,
  database,
  views,
}: Pick<LangWatchQLDiagnosticsInput, "validation" | "database" | "views">): UnboundedTimeRead[] {
  const reads = new Map<string, UnboundedTimeRead>();
  for (const block of validation.blocks) {
    const filtered = new Set(block.filteredColumns);
    for (const { viewName, view } of resolveTableReferences({ block, database, views })) {
      const { timeColumn } = view;
      if (!timeColumn || reads.has(viewName)) continue;
      const bounded = filtered.has(timeColumn.toLowerCase());
      if (!bounded) reads.set(viewName, { viewName, view, timeColumn });
    }
  }
  return [...reads.values()];
}
