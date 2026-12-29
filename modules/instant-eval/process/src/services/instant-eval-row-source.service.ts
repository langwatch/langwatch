/**
 * The reads a run performs, each a pass Analytics wraps around the caller's own
 * statement after re-validating it, run as the project's restricted identity. A result cut
 * short is an error here, never a shorter answer.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  isLangWatchQLPassKeyColumn,
  type LangWatchQLCaller,
  type LangWatchQLColumn,
  type LangWatchQLPass,
  type LangWatchQLPassInput,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
} from "@langwatch/analytics-contract";
import {
  InstantEvalNotEnabledError,
  InstantEvalPaymentRequiredError,
} from "@langwatch/instant-eval-contract";

import { instantEvalSampleBuckets } from "../rules/instant-eval-composition.rules.ts";
import { isInstantEvalQueryIdentityRefused } from "../rules/instant-eval-query-identity.rules.ts";
import {
  instantEvalRowKeyOf,
  type InstantEvalCursor,
  type InstantEvalKeyPage,
  type InstantEvalRowKey,
} from "../rules/instant-eval-row-keys.rules.ts";

/**
 * Raised when a read came back cut short by the executor's result ceiling:
 * every read here is one whose length is part of the answer.
 */
export class InstantEvalResultTruncatedError extends Error {
  constructor(pass: string) {
    super(
      `the instant eval ${pass} pass came back truncated; narrow the statement or lower the page size`,
    );
    this.name = "InstantEvalResultTruncatedError";
  }
}

/** The Analytics peer, narrowed to the one operation every pass runs. */
export interface InstantEvalStatementRunner {
  executeLangWatchQLPass(input: LangWatchQLPassInput): Promise<LangWatchQLQueryResult>;
}

/** This module's own answer to whether the project may call an eval function. */
export interface InstantEvalGate {
  isEnabled(input: { projectId: string }): Promise<boolean>;
  /** Asked only once a pass is refused, to say payment rather than release. */
  isPaymentRequired(input: { projectId: string }): Promise<boolean>;
}

/** What one pass reads about its selection, whoever asked for it. */
interface InstantEvalPassInput {
  readonly caller: LangWatchQLCaller;
  readonly protections: LangWatchQLProtections;
  readonly sql: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export class InstantEvalRowSourceService {
  private constructor(
    private readonly analytics: InstantEvalStatementRunner,
    private readonly access: InstantEvalGate,
  ) {}

  static create({
    analytics,
    access,
  }: {
    analytics: InstantEvalStatementRunner;
    /** Asked on every pass, because Analytics takes the eval gate from its caller. */
    access: InstantEvalGate;
  }): InstantEvalRowSourceService {
    return new InstantEvalRowSourceService(analytics, access);
  }

  /** What the statement projects, without reading a row or judging anything. */
  async probe(input: InstantEvalPassInput): Promise<readonly LangWatchQLColumn[]> {
    const execution = await this.#run({ ...input, pass: { kind: "probe" }, maxRows: 1 });

    return execution.columns;
  }

  /**
   * How many rows the statement matches, counted at most `limit`. Separate
   * from {@link keys}: reading a hundred thousand keys to learn a run's total
   * is past the executor's own result ceiling.
   */
  async count(input: InstantEvalPassInput & { limit: number }): Promise<number> {
    const execution = await this.#run({
      ...input,
      pass: { kind: "count", limit: input.limit },
      maxRows: 1,
      name: "count",
    });
    const total = execution.rows[0]?.total;
    if (typeof total === "number") return total;
    // ClickHouse renders a UInt64 as a decimal string in JSON, which is what a
    // count comes back as on every path that matters here.
    const parsed = typeof total === "string" ? Number.parseInt(total, 10) : Number.NaN;

    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** One page of row keys, after the key the previous page ended on. */
  async keys(
    input: InstantEvalPassInput & {
      /** The optional key columns the statement projects, from {@link probe}. */
      keyColumns: readonly string[];
      limit: number;
      after?: InstantEvalCursor;
    },
  ): Promise<InstantEvalKeyPage> {
    // One row past the page, which is how "there is more" is learned without a
    // second count over the same statement.
    const probeLimit = input.limit + 1;
    const execution = await this.#run({
      ...input,
      pass: {
        kind: "keys",
        keyColumns: input.keyColumns.filter(isLangWatchQLPassKeyColumn),
        limit: probeLimit,
        ...(input.after === undefined ? {} : { after: input.after }),
      },
      maxRows: probeLimit,
      name: "key",
    });

    return {
      keys: execution.rows.slice(0, input.limit).map(instantEvalRowKeyOf),
      hasMore: execution.rows.length > input.limit,
    };
  }

  /**
   * A sample of the selection's keys, spread across the whole of it: the first
   * fifty keys of a statement ordered by conversation id are the fifty lowest
   * ids, and measuring those sizes and prices the wrong rows.
   */
  async sampleKeys(
    input: InstantEvalPassInput & {
      keyColumns: readonly string[];
      limit: number;
      /** Rows the statement matches, which sets how wide the spread has to be. */
      total: number;
    },
  ): Promise<readonly InstantEvalRowKey[]> {
    const execution = await this.#run({
      ...input,
      pass: {
        kind: "sample",
        keyColumns: input.keyColumns.filter(isLangWatchQLPassKeyColumn),
        limit: input.limit,
        buckets: instantEvalSampleBuckets({ total: input.total, limit: input.limit }),
      },
      maxRows: input.limit,
    });

    return execution.rows.map(instantEvalRowKeyOf);
  }

  /**
   * Runs one pass as the caller and refuses a result that outgrew its bound.
   * `name` names the read in the refusal; a pass that cannot outgrow its own
   * SQL bound passes none.
   */
  async #run({
    caller,
    protections,
    sql,
    parameters,
    pass,
    maxRows,
    name,
  }: InstantEvalPassInput & {
    pass: LangWatchQLPass;
    maxRows: number;
    name?: string;
  }): Promise<LangWatchQLQueryResult> {
    const isInstantEvalsEnabled = await this.access.isEnabled({ projectId: caller.id });
    let execution: LangWatchQLQueryResult;
    try {
      execution = await this.analytics.executeLangWatchQLPass({
        project: caller,
        protections,
        sql,
        ...(parameters && Object.keys(parameters).length > 0 ? { parameters } : {}),
        pass,
        isInstantEvalsEnabled,
      });
    } catch (error) {
      if (!isInstantEvalQueryIdentityRefused(error)) throw error;
      if (await this.access.isPaymentRequired({ projectId: caller.id })) {
        throw new InstantEvalPaymentRequiredError();
      }
      throw new InstantEvalNotEnabledError();
    }
    const isTruncated = execution.rows.length > maxRows;
    if (isTruncated && name !== undefined) throw new InstantEvalResultTruncatedError(name);

    return execution;
  }
}
