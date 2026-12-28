/**
 * The stage that runs after the query, turning the keys the database answered
 * with into values: collect the distinct keys, check the caps before any fetch,
 * read once per kind, compute once per key, re-declare the column's type.
 * @see specs/lwql/app-functions.feature
 */

import {
  type LangWatchQLAppFunctionCall,
  type LangWatchQLColumn,
  type LangWatchQLPassInput,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
  type LangWatchQLTextHydrationInput,
  type LangWatchQLTextPage,
} from "@langwatch/analytics-contract";
import type { InstantEvalTranscriptFit } from "@langwatch/instant-eval-contract";

import {
  assembleLangWatchQLHydration,
  DEFAULT_LWQL_HYDRATION_LIMITS,
  type LangWatchQLHydrationLimits,
  type LangWatchQLHydrationResult,
} from "../rules/langwatch-ql-hydration-assembly.rules.ts";
import {
  assertLangWatchQLKeyCaps,
  collectLangWatchQLKeys,
  langWatchQLExtractionPlan,
} from "../rules/langwatch-ql-hydration-plan.rules.ts";
import type { LangWatchQLHydrationComputeService } from "./langwatch-ql-hydration-compute.service.ts";
import {
  type LangWatchQLHydrationReadService,
  LWQL_NO_TRACES,
} from "./langwatch-ql-hydration-read.service.ts";

/** The execute path a text hydration reads its rows through. */
interface LangWatchQLStatementRunner {
  executeLangWatchQLPass(input: LangWatchQLPassInput): Promise<LangWatchQLQueryResult>;
}

/** A hydrated result, and when each trace it read by id started. */
export interface LangWatchQLHydrated extends LangWatchQLHydrationResult {
  /** Epoch milliseconds by trace id; a trace the reads did not find is absent. */
  readonly traceStartedAt: ReadonlyMap<string, number>;
}

export class LangWatchQLHydrationService {
  private readonly reads: LangWatchQLHydrationReadService;
  private readonly compute: LangWatchQLHydrationComputeService;
  private readonly runner: LangWatchQLStatementRunner;
  private readonly limits: LangWatchQLHydrationLimits;

  private constructor(deps: {
    reads: LangWatchQLHydrationReadService;
    compute: LangWatchQLHydrationComputeService;
    runner: LangWatchQLStatementRunner;
    limits: LangWatchQLHydrationLimits;
  }) {
    this.reads = deps.reads;
    this.compute = deps.compute;
    this.runner = deps.runner;
    this.limits = deps.limits;
  }

  static create({
    reads,
    compute,
    runner,
    limits = DEFAULT_LWQL_HYDRATION_LIMITS,
  }: {
    reads: LangWatchQLHydrationReadService;
    compute: LangWatchQLHydrationComputeService;
    runner: LangWatchQLStatementRunner;
    limits?: LangWatchQLHydrationLimits;
  }): LangWatchQLHydrationService {
    return new LangWatchQLHydrationService({ reads, compute, runner, limits });
  }

  /**
   * Replaces every app-function key in a finished result with the value it
   * names. Returns the result unchanged, and reads nothing, when the statement
   * called no app function.
   */
  async hydrate({
    projectIds,
    protections,
    calls,
    columns,
    rows,
    signal,
    judgeFits,
  }: {
    projectIds: readonly string[];
    protections: LangWatchQLProtections;
    calls: readonly LangWatchQLAppFunctionCall[];
    columns: readonly LangWatchQLColumn[];
    rows: readonly Record<string, unknown>[];
    signal?: AbortSignal;
    /** By output column: the judge's budget a judged conversation is re-rendered under. */
    judgeFits?: ReadonlyMap<string, InstantEvalTranscriptFit>;
  }): Promise<LangWatchQLHydrated> {
    if (calls.length === 0) {
      return {
        columns,
        rows,
        isTruncatedByBytes: false,
        valueTruncations: [],
        unresolvedKeys: [],
        traceStartedAt: new Map(),
      };
    }

    const resolved = collectLangWatchQLKeys({ calls, rows });
    assertLangWatchQLKeyCaps(resolved);

    const traces =
      resolved.length === 0
        ? LWQL_NO_TRACES
        : await this.reads.readTraces({
            projectIds,
            protections,
            resolved,
            maxReadBytes: this.limits.maxReadBytes,
            ...(signal ? { signal } : {}),
          });
    const computed = await this.compute.computeValues({
      resolved,
      traces,
      maxHydratedValueBytes: this.limits.maxHydratedValueBytes,
      ...(judgeFits ? { judgeFits } : {}),
    });

    return {
      ...assembleLangWatchQLHydration({ columns, rows, resolved, computed, limits: this.limits }),
      traceStartedAt: new Map(
        [...traces.byId].map(([traceId, trace]) => [traceId, trace.timestamps.started_at]),
      ),
    };
  }

  /**
   * One page with the judged columns holding the text that would be judged
   * rather than a verdict. No classifier is called and nothing is charged:
   * reading what a run judges must not cost what judging it costs.
   */
  async hydrateTexts(
    input: LangWatchQLTextHydrationInput,
  ): Promise<readonly Record<string, unknown>[]> {
    return (await this.hydrateTextPage(input)).rows;
  }

  /** {@link hydrateTexts}, saying whether the byte ceiling dropped trailing rows. */
  async hydrateTextPage({
    project,
    protections,
    sql,
    parameters,
    calls,
    traceIds,
    conversationIds,
    window,
    timeWindow,
    isInstantEvalsEnabled,
  }: LangWatchQLTextHydrationInput): Promise<LangWatchQLTextPage> {
    if (traceIds.length === 0) return { rows: [], isComplete: true };
    const execution = await this.runner.executeLangWatchQLPass({
      project,
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      ...(window ? { window } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      pass: { kind: "page", traceIds, ...(conversationIds ? { conversationIds } : {}) },
      isInstantEvalsEnabled,
    });
    const hydrated = await this.hydrate({
      projectIds: [project.id],
      protections,
      calls: langWatchQLExtractionPlan(calls),
      columns: execution.columns,
      rows: execution.rows,
    });

    return { rows: hydrated.rows, isComplete: !hydrated.isTruncatedByBytes };
  }
}
