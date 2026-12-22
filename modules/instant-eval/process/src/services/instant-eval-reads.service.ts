/**
 * Reading a run back. Every judgement read is bounded by the run's own
 * timestamps, which is what prunes partitions instead of walking the table.
 *
 * @see modules/instant-eval/specs/instant-eval-api.feature
 */

import {
  type InstantEvalJudgmentStatus,
  type InstantEvalUsageCount,
  type InstantEvalDailyRunCount,
  InstantEvalRunNotFoundError,
  type InstantEvalRunProgress,
} from "@langwatch/instant-eval-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import { INSTANT_EVAL_STALL_THRESHOLD_MS } from "../eventing/instant-eval-processing-data.process.ts";
import type {
  InstantEvalJudgmentPage,
  InstantEvalJudgmentsRepository,
} from "../repositories/instant-eval-judgments.repository.ts";
import type {
  InstantEvalRunRepository,
  InstantEvalRunRow,
} from "../repositories/instant-eval-run.repository.ts";
import { instantEvalWrittenWindow } from "../rules/instant-eval-judgments.rules.ts";
import { instantEvalRunAsRead } from "../rules/instant-eval-run-stall.rules.ts";
import { publishedInstantEvalStatus } from "../rules/instant-eval-run-status.rules.ts";
import type { EvalResultsUsageService } from "./eval-results-usage.service.ts";

export class InstantEvalReadsService {
  private readonly runs: InstantEvalRunRepository;
  private readonly judgments: InstantEvalJudgmentsRepository;
  private readonly judgedResults: Pick<EvalResultsUsageService, "countJudgedResults"> | undefined;
  private readonly now: () => Instant;

  private constructor(options: {
    runs: InstantEvalRunRepository;
    judgments: InstantEvalJudgmentsRepository;
    judgedResults: Pick<EvalResultsUsageService, "countJudgedResults"> | undefined;
    now: () => Instant;
  }) {
    this.runs = options.runs;
    this.judgments = options.judgments;
    this.judgedResults = options.judgedResults;
    this.now = options.now;
  }

  static create({
    runs,
    judgments,
    judgedResults,
    now = nowInstant,
  }: {
    runs: InstantEvalRunRepository;
    judgments: InstantEvalJudgmentsRepository;
    /** The judged results the kept rows count (ADR-189); absent, the report leaves them out. */
    judgedResults?: Pick<EvalResultsUsageService, "countJudgedResults">;
    now?: () => Instant;
  }): InstantEvalReadsService {
    return new InstantEvalReadsService({ runs, judgments, judgedResults, now });
  }

  /** The usage report's figures (ADR-156, section 10). */
  async countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<InstantEvalUsageCount> {
    const [runs, judgments, judgedResults] = await Promise.all([
      this.runs.countUsage(input),
      this.judgments.countUsage(input),
      this.judgedResults ? this.judgedResults.countJudgedResults(input) : {},
    ]);
    return { ...runs, judgments, ...judgedResults };
  }

  /** Staff investigation counts (ADR-202): counts, codes and USD only. */
  findDailyRunCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<InstantEvalDailyRunCount[]> {
    if (input.until <= input.since) return Promise.resolve([]);
    return this.runs.findDailyRunCounts(input);
  }

  /** The run as stored, before a stall reads it as failed: what cancellation decides on. */
  async getStoredRun({
    projectId,
    runId,
  }: {
    projectId: string;
    runId: string;
  }): Promise<InstantEvalRunRow> {
    const row = await this.runs.findById({ projectId, runId });
    if (!row) throw new InstantEvalRunNotFoundError({ runId });
    return row;
  }

  /** The run, or the refusal naming the id that has none. */
  async getRun({
    projectId,
    runId,
  }: {
    projectId: string;
    runId: string;
  }): Promise<InstantEvalRunRow> {
    const row = await this.getStoredRun({ projectId, runId });
    return instantEvalRunAsRead({
      row,
      now: this.now(),
      stallThresholdMs: INSTANT_EVAL_STALL_THRESHOLD_MS,
    });
  }

  /** The project's runs, newest first. Empty when it has none. */
  async findRuns(input: {
    projectId: string;
    limit: number;
    before?: Instant;
    beforeId?: string;
  }): Promise<InstantEvalRunRow[]> {
    const now = this.now();
    const rows = await this.runs.findPage(input);
    return rows.map((row) =>
      instantEvalRunAsRead({ row, now, stallThresholdMs: INSTANT_EVAL_STALL_THRESHOLD_MS }),
    );
  }

  /** One page of the run's judgements. */
  async getResultsPage({
    projectId,
    runId,
    limit,
    questionId,
    isMatched,
    status,
    cursor,
  }: {
    projectId: string;
    runId: string;
    limit: number;
    questionId?: string;
    isMatched?: boolean;
    status?: InstantEvalJudgmentStatus;
    cursor?: string;
  }): Promise<InstantEvalJudgmentPage> {
    const row = await this.getRun({ projectId, runId });
    return this.judgments.getPage({
      projectId,
      runId,
      ...instantEvalWrittenWindow(row, this.now()),
      limit,
      ...(questionId === undefined ? {} : { questionId }),
      ...(isMatched === undefined ? {} : { matched: isMatched }),
      ...(status === undefined ? {} : { status }),
      ...(cursor === undefined ? {} : { cursor }),
    });
  }

  /**
   * The counters of the runs a client named, dropping the ids it may not
   * read: the read carrying them is the list the user is looking at, and a
   * refusal there would blank the table for a chip matching nothing.
   */
  async findRunProgress({
    projectId,
    runIds,
  }: {
    projectId: string;
    runIds: readonly string[];
  }): Promise<InstantEvalRunProgress[]> {
    const rows = await Promise.all(runIds.map((runId) => this.runs.findById({ projectId, runId })));
    const now = this.now();
    return rows
      .filter(isRow)
      .map((row) =>
        toProgress(
          instantEvalRunAsRead({ row, now, stallThresholdMs: INSTANT_EVAL_STALL_THRESHOLD_MS }),
        ),
      );
  }
}

function isRow(row: InstantEvalRunRow | null): row is InstantEvalRunRow {
  return row !== null;
}

function toProgress(row: InstantEvalRunRow): InstantEvalRunProgress {
  return {
    id: row.id,
    status: publishedInstantEvalStatus(row.status),
    total: row.total,
    progress: row.progress,
    matched: row.matched,
    failed: row.failed,
    skipped: row.skipped,
    error: row.error,
    priceUsd: row.priceUsd,
    finishedAtMs: row.finishedAt?.epochMilliseconds ?? null,
  };
}
