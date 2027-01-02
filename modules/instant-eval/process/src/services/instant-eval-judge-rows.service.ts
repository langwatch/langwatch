/**
 * Judging rows whose judged columns hold text: one request per distinct text of a row, a fixed
 * number in flight, a stop that keeps what was answered. Shared by a run's page and a query.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 * @see specs/lwql/eval-functions.feature
 */

import { HandledError } from "@langwatch/handled-error";
import {
  InstantEvalClassifierUnavailableError,
  InstantEvalJudgeStoppedError,
  instantEvalClassifierSendWorstCaseTokens,
  instantEvalCostUsd,
  instantEvalFittedTextMaxBytes,
  instantEvalSkipped,
  NANO_USD_PER_USD,
  pickInstantEvalJudgementRoutedSpend,
  type InstantEvalJudgeCostCeiling,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";

import type {
  InstantEvalClassifyRequest,
  InstantEvalJudgeChannel,
} from "../channels/instant-eval-judging.channel.ts";
import {
  assertInstantEvalPageBudget,
  emptyInstantEvalJudgeUsage,
  instantEvalJudgedRows,
  instantEvalJudgedSizeOf,
  instantEvalJudgementUnits,
  instantEvalPageTokenBudget,
  type InstantEvalJudgedSize,
  type InstantEvalJudgementUnit,
} from "../rules/instant-eval-judge-page.rules.ts";
import type { InstantEvalRunQuestion } from "../rules/instant-eval-run-questions.rules.ts";
import type {
  EvalResultsJudgedUnit,
  EvalResultsRecall,
  EvalResultsRecallService,
  EvalResultsSourceReference,
} from "./eval-results-recall.service.ts";
import { InstantEvalReaskService } from "./instant-eval-reask.service.ts";

const UTF8 = new TextEncoder();

/**
 * Classifications one batch of rows keeps in flight. High enough that the judge's own token
 * bucket, rather than the number of open requests, is what it waits on: at about 250 ms a
 * call, thirty-two could never reach that rate.
 */
export const INSTANT_EVAL_JUDGE_CONCURRENCY = 128;

/** What the requests sent and what they cost. */
export interface InstantEvalJudgeUsage {
  requests: number;
  inputTokens: number;
  /** Output tokens the judgements reported: carried to the spend row, never priced. */
  outputTokens: number;
  skipped: Record<string, number>;
  limiterWaitMs: number;
  /** The summed cost of routed judgements, and the input tokens that cost covers. */
  costNanoUsd: number;
  routedInputTokens: number;
}

/** The rows as they are written, and what judging them sent. */
export interface InstantEvalRowsJudgement {
  readonly rows: readonly Record<string, unknown>[];
  readonly usage: InstantEvalJudgeUsage;
  /** Present when a stop reached the rows, naming the ones it left unjudged. */
  readonly cancellation?: { readonly unjudgedRows: readonly number[] };
  /** Verdicts answered from kept results rather than by a judge call. */
  readonly recalled?: number;
}

/** Where a batch's kept results are recalled and written; absent, nothing is kept. */
type InstantEvalKeptResults = Pick<EvalResultsRecallService, "recall" | "write">;

export class InstantEvalJudgeRowsService {
  private constructor(
    private readonly judge: InstantEvalJudgeChannel,
    private readonly concurrency: number,
    private readonly results: InstantEvalKeptResults | undefined,
  ) {}

  static create({
    judge,
    concurrency = INSTANT_EVAL_JUDGE_CONCURRENCY,
    results,
  }: {
    judge: InstantEvalJudgeChannel;
    concurrency?: number;
    /** Recalls before judging and keeps what was judged (ADR-189). */
    results?: InstantEvalKeptResults;
  }): InstantEvalJudgeRowsService {
    return new InstantEvalJudgeRowsService(judge, concurrency, results);
  }

  /** What judging the rows would send, before anything is recalled. */
  sizeOf({
    rows,
    questions,
  }: {
    rows: readonly Record<string, unknown>[];
    questions: readonly InstantEvalRunQuestion[];
  }): InstantEvalJudgedSize {
    const { limits } = this.judge;
    return instantEvalJudgedSizeOf({
      units: instantEvalJudgementUnits({ rows, questions, limits }),
      limits,
    });
  }

  /**
   * One request per text, at most {@link concurrency} in flight. `tokenBudget` caps what is left
   * after recall before anything is sent; absent, it is a page's (the judge's state per row). A
   * routed batch sends `route` and its `costCeiling` with every request.
   */
  async judgeRows({
    projectId,
    rows,
    questions,
    tokenBudget,
    signal,
    source,
    route,
    costCeiling,
    onLateSpend,
    isReasked = false,
    usage = emptyInstantEvalJudgeUsage(),
  }: {
    projectId: string;
    rows: readonly Record<string, unknown>[];
    questions: readonly InstantEvalRunQuestion[];
    tokenBudget?: number;
    signal: AbortSignal | null;
    /** Who asked, which the kept rows name; absent, nothing is recalled or kept. */
    source?: EvalResultsSourceReference;
    route?: InstantEvalJudgeRouteRequest;
    costCeiling?: InstantEvalJudgeCostCeiling;
    /** Told what a routed send cost when its usage came only after the batch gave it up. */
    onLateSpend?: InstantEvalClassifyRequest["onLateSpend"];
    /** Asks again what a passing refusal left unsent, and throws where it does not pass. */
    isReasked?: boolean;
    /** Where the spend is summed; a caller that passes its own can bill it when judging throws. */
    usage?: InstantEvalJudgeUsage;
  }): Promise<InstantEvalRowsJudgement> {
    const { limits } = this.judge;
    const asked = instantEvalJudgementUnits({ rows, questions, limits });
    const recall =
      this.results && source
        ? await this.results.recall({ projectId, rows, units: asked, route })
        : undefined;
    const units = recall?.units ?? asked;
    assertInstantEvalPageBudget({
      units,
      budget: tokenBudget ?? instantEvalPageTokenBudget({ rows: rows.length, limits }),
      limits,
    });

    const cells = new Map<number, Map<string, InstantEvalVerdict | null>>();
    const answered: EvalResultsJudgedUnit[] = [];
    const lost: unknown[] = [];
    const routing = {
      ...(route ? { route } : {}),
      ...(costCeiling ? { costCeiling } : {}),
      ...(onLateSpend ? { onLateSpend } : {}),
    };
    const reask = InstantEvalReaskService.create<InstantEvalJudgementUnit>({ signal });
    const ask = (items: readonly InstantEvalJudgementUnit[]) =>
      inParallel({ items, limit: this.concurrency, signal, run: judgeUnit });
    const judgeUnit = async (unit: InstantEvalJudgementUnit) => {
      const judgement =
        (await this.#classify({ projectId, unit, signal, usage, lost, routing })) ?? LOST_JUDGEMENT;
      if (isReasked && judgement.isUnsent) {
        reask.add(unit);
        return;
      }
      record({ unit, judgement, cells, usage });
      // Kept, it would answer a later routed call as if the routed models had judged it.
      if (!judgement.isRouteDropped) answered.push({ unit, judgement });
    };
    await ask(units);
    await reask.drain(ask);
    const recalled = recall?.recalled.length ?? 0;
    assertNotAllLost({ lost, units, recalled });
    if (recall && source) {
      await this.#keep({ projectId, source, recall, answered, cells });
    }
    // Thrown after what was judged is kept, so a page judged again recalls it.
    reask.assertAllSent();
    // Read last, so a stop during the write above still names the rows left unsent.
    const isCancelled = signal?.aborted === true;

    const judged = instantEvalJudgedRows({ rows, questions, cells });

    return {
      rows: judged.rows,
      usage,
      ...(isCancelled ? { cancellation: { unjudgedRows: judged.unjudgedRows } } : {}),
      ...(recalled > 0 ? { recalled } : {}),
    };
  }

  /** Files the recalled verdicts beside the judged ones, then keeps what was judged. */
  async #keep({
    projectId,
    source,
    recall,
    answered,
    cells,
  }: {
    projectId: string;
    source: EvalResultsSourceReference;
    recall: EvalResultsRecall;
    answered: readonly EvalResultsJudgedUnit[];
    cells: Map<number, Map<string, InstantEvalVerdict | null>>;
  }): Promise<void> {
    for (const { rowIndex, questionId, verdict } of recall.recalled) {
      const row = cells.get(rowIndex) ?? new Map<string, InstantEvalVerdict | null>();
      row.set(questionId, verdict);
      cells.set(rowIndex, row);
    }
    await this.results?.write({ projectId, source, recall, judged: answered });
  }

  /**
   * One unit's judgement, or null when the judge could not be used. A stop is
   * rethrown rather than counted: swallowing it would turn an abandoned batch
   * into nulls and let the remaining units keep spending.
   */
  async #classify({
    projectId,
    unit,
    signal,
    usage,
    lost,
    routing,
  }: {
    projectId: string;
    unit: InstantEvalJudgementUnit;
    signal: AbortSignal | null;
    usage: InstantEvalJudgeUsage;
    /** Where the reason a unit was lost is kept. */
    lost: unknown[];
    routing: Pick<InstantEvalClassifyRequest, "route" | "costCeiling" | "onLateSpend">;
  }): Promise<InstantEvalJudgement | null> {
    const questions = unit.questions.map((question) => question.question);
    // A ceiling with no route bounds the classifier too: a send that cannot fit is skipped.
    const { costCeiling } = routing;
    const heldNanoUsd =
      costCeiling && !routing.route ? this.#classifierWorstCaseNanoUsd({ unit, questions }) : 0;
    if (
      costCeiling &&
      heldNanoUsd > 0 &&
      !(await costCeiling.hold(heldNanoUsd, signal ?? undefined))
    ) {
      return instantEvalSkipped("query_cost_ceiling");
    }
    let billedNanoUsd = 0;
    const onUsageUnread = () => void (billedNanoUsd = heldNanoUsd);
    try {
      const judgement = await this.judge.classify(
        {
          projectId,
          text: unit.text,
          questions,
          ...routing,
          ...(heldNanoUsd > 0 ? { onUsageUnread } : {}),
        },
        signal ?? undefined,
      );
      if (heldNanoUsd > 0) {
        // Never under a hold kept whole for usage that was lost.
        billedNanoUsd = Math.max(billedNanoUsd, this.#classifierCostNanoUsd(judgement.inputTokens));
      }
      return judgement;
    } catch (error) {
      // A routed call stopped after paid legs: what they spent is billed with the batch.
      if (error instanceof InstantEvalJudgeStoppedError) {
        usage.requests += 1;
        usage.inputTokens += error.inputTokens;
        usage.outputTokens += error.outputTokens;
        recordRoutedCost({ judgement: error, usage });
      }
      if (signal?.aborted || isAbortError(error)) throw error;
      lost.push(error);

      return null;
    } finally {
      if (costCeiling && heldNanoUsd > 0) {
        costCeiling.settle({ heldNanoUsd, costNanoUsd: billedNanoUsd });
      }
    }
  }

  /** What one classifier send can cost us: a token per byte of the text as cut, plus slack. */
  #classifierWorstCaseNanoUsd({
    unit,
    questions,
  }: {
    unit: InstantEvalJudgementUnit;
    questions: readonly InstantEvalQuestion[];
  }): number {
    return this.#classifierCostNanoUsd(
      instantEvalClassifierSendWorstCaseTokens({
        textBytes: instantEvalFittedTextMaxBytes({
          text: unit.text,
          questions,
          limits: this.judge.limits,
        }),
        questionsBytes: UTF8.encode(JSON.stringify(questions)).length,
      }),
    );
  }

  #classifierCostNanoUsd(inputTokens: number): number {
    const { pricing } = this.judge;
    return Math.ceil(instantEvalCostUsd({ inputTokens, pricing }) * NANO_USD_PER_USD);
  }
}

/**
 * Every unit failing is the judge not answering at all, and rows of nulls would read as "nothing
 * matched". One shared reason is thrown as itself. A recalled verdict is an answer, so a batch
 * holding one is delivered.
 */
function assertNotAllLost({
  lost,
  units,
  recalled,
}: {
  lost: readonly unknown[];
  units: readonly InstantEvalJudgementUnit[];
  recalled: number;
}): void {
  if (lost.length === 0 || lost.length < units.length || recalled > 0) return;
  throw getTotalLossError(lost);
}

/** The one handled error every lost unit failed with, else the judge being unavailable. */
function getTotalLossError(errors: readonly unknown[]): HandledError {
  const [first] = errors;
  const isShared =
    first instanceof HandledError &&
    errors.every((error) => error instanceof HandledError && error.code === first.code);
  return isShared ? first : new InstantEvalClassifierUnavailableError();
}

/** What a unit the judge lost is recorded as: a skip, with the reason. */
const LOST_JUDGEMENT: InstantEvalJudgement = {
  verdicts: [],
  skippedReason: "classifier_failed",
  inputTokens: 0,
  isTextTruncated: false,
};

/**
 * One answer, filed. Every question of the unit gets a cell — null where the
 * judgement carries no verdict for it — because a question that was asked and
 * declined is a null the caller explains, not one a stop left behind.
 */
function record({
  unit,
  judgement,
  cells,
  usage,
}: {
  unit: InstantEvalJudgementUnit;
  judgement: InstantEvalJudgement;
  cells: Map<number, Map<string, InstantEvalVerdict | null>>;
  usage: InstantEvalJudgeUsage;
}): void {
  usage.requests += 1;
  usage.inputTokens += judgement.inputTokens;
  usage.outputTokens += judgement.outputTokens ?? 0;
  usage.limiterWaitMs += judgement.limiterWaitMs ?? 0;
  recordRoutedCost({ judgement, usage });
  // A row refused only some of its questions says why those cells are null too.
  const refused = judgement.refusedQuestionIds?.length ? "classifier_refused" : undefined;
  const reason = judgement.skippedReason ?? refused;
  if (reason) usage.skipped[reason] = (usage.skipped[reason] ?? 0) + 1;

  const byQuestion = new Map(judgement.verdicts.map((verdict) => [verdict.questionId, verdict]));
  const row = cells.get(unit.rowIndex) ?? new Map<string, InstantEvalVerdict | null>();
  for (const question of unit.questions) {
    row.set(question.id, byQuestion.get(question.id) ?? null);
  }
  cells.set(unit.rowIndex, row);
}

/** A routed judgement's or stopped call's cost, and the tokens it covers, summed into the usage. */
function recordRoutedCost({
  judgement,
  usage,
}: {
  judgement: Pick<InstantEvalJudgement, "inputTokens" | "costNanoUsd">;
  usage: InstantEvalJudgeUsage;
}): void {
  const routed = pickInstantEvalJudgementRoutedSpend(judgement);
  if (!routed) return;
  usage.costNanoUsd += routed.costNanoUsd;
  usage.routedInputTokens += routed.routedInputTokens;
}

/** Whether a thrown value is a stop rather than a failure. */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/**
 * Runs the units with a fixed number in flight. A stop settles what is in flight rather than
 * throwing: a unit already answered was paid for, and its verdict is kept.
 */
async function inParallel<T>({
  items,
  limit,
  run,
  signal,
}: {
  items: readonly T[];
  limit: number;
  run: (item: T) => Promise<void>;
  signal: AbortSignal | null;
}): Promise<void> {
  let next = 0;
  const take = () => items[next++];
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () =>
      drain({ take, run, signal }),
    ),
  );
}

/**
 * One worker: takes units until there are none, or until the signal fires.
 * Checked between units as well as inside the request, so rows the caller
 * walked away from stop before the next classification.
 */
async function drain<T>({
  take,
  run,
  signal,
}: {
  take: () => T | undefined;
  run: (item: T) => Promise<void>;
  signal: AbortSignal | null;
}): Promise<void> {
  while (!signal?.aborted) {
    const item = take();
    if (item === undefined) return;
    if (await runOrStop({ item, run, signal })) return;
  }
}

/**
 * Runs one unit; true when the stop ended it, which ends the worker too. Only
 * the caller's own signal is a stop: an abort the judge raised on its own is a
 * failed unit, and swallowing it would read as a judge answering nulls.
 */
async function runOrStop<T>({
  item,
  run,
  signal,
}: {
  item: T;
  run: (item: T) => Promise<void>;
  signal: AbortSignal | null;
}): Promise<boolean> {
  try {
    await run(item);

    return false;
  } catch (error) {
    if (signal?.aborted) return true;
    throw error;
  }
}
