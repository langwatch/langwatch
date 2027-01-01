/**
 * One judged page of a run written to the run's own judgements, with what it counted.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { InstantEvalJudgmentsRepository } from "../repositories/instant-eval-judgments.repository.ts";
import {
  INSTANT_EVAL_PAGE_FAILURE_CEILING,
  instantEvalPageFailureRate,
  instantEvalSkipReason,
  mapInstantEvalPage,
  type InstantEvalPageCounters,
} from "../rules/instant-eval-judgments.rules.ts";
import type { InstantEvalRowsJudgement } from "./instant-eval-judge-rows.service.ts";
import type { InstantEvalLoadedRun } from "./instant-eval-run-context.service.ts";

export class InstantEvalPageWriteService {
  private constructor(
    private readonly judgments: Pick<InstantEvalJudgmentsRepository, "insert">,
    private readonly now: () => number,
  ) {}

  static create({
    judgments,
    now,
  }: {
    judgments: Pick<InstantEvalJudgmentsRepository, "insert">;
    now: () => number;
  }): InstantEvalPageWriteService {
    return new InstantEvalPageWriteService(judgments, now);
  }

  /**
   * The judgements, then the counters. Written BEFORE the page is recorded as
   * judged, keyed so a redelivery re-inserts the same rows rather than
   * doubling them; a page that mostly failed is thrown instead of written.
   */
  async write({
    loaded,
    input,
    judged,
    rows,
    keys,
    unjudgedRows,
  }: {
    loaded: InstantEvalLoadedRun;
    input: Readonly<{ projectId: string; runId: string; page: number }>;
    judged: InstantEvalRowsJudgement;
    rows: readonly Record<string, unknown>[];
    keys: Parameters<typeof mapInstantEvalPage>[0]["keys"];
    unjudgedRows?: Parameters<typeof mapInstantEvalPage>[0]["unjudgedRows"];
  }): Promise<InstantEvalPageCounters> {
    const mapping = mapInstantEvalPage({
      tenantId: input.projectId,
      runId: input.runId,
      questions: loaded.questions,
      rows,
      keys,
      skipReason: instantEvalSkipReason(judged.usage.skipped),
      ...(unjudgedRows ? { unjudgedRows } : {}),
      now: this.now(),
    });
    const failureRate = instantEvalPageFailureRate({
      counters: mapping.counters,
      questions: loaded.questions.length,
    });
    if (failureRate > INSTANT_EVAL_PAGE_FAILURE_CEILING) {
      throw new Error(
        `instant eval page ${input.page} of run ${input.runId} lost ${Math.round(failureRate * 100)}% of its judgements`,
      );
    }
    await this.judgments.insert(mapping.records);

    return mapping.counters;
  }
}
