import type { Actor, RestCredentialPrincipal } from "@langwatch/authorization";
import type {
  InstantEvalClassifierLimits,
  InstantEvalJudgement,
  InstantEvalLateSpend,
  InstantEvalQuestion,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { moduleApi } from "@langwatch/module";
import type { Instant } from "@langwatch/time";

import type {
  InstantEvalJudgeModel,
  InstantEvalQueryJudging,
  InstantEvalQueryJudgingInput,
} from "./instant-eval-judging.ts";
import type { InstantEvalJudgmentStatus, InstantEvalTarget } from "./instant-eval-limits.ts";
import type {
  InstantEvalAccessStatus,
  InstantEvalEstimateWire,
  InstantEvalFreeAllowance,
  InstantEvalOptInAccess,
  InstantEvalResultsWire,
  InstantEvalRunWire,
  InstantEvalSampleWire,
  InstantEvalShorthandInput,
  InstantEvalTraceResultWire,
  SelfHostedJudgeAccess,
} from "./instant-eval.schemas.ts";

/**
 * What a caller sends to start or price a run: a statement or a target, never
 * both and never neither. A target is expanded into a statement first, so
 * every field below it describes that statement too.
 */
export interface InstantEvalRunInput {
  readonly sql?: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
  /** A target, a trace filter and the questions, in place of a statement. */
  readonly shorthand?: InstantEvalShorthandInput;
  readonly name?: string;
  /**
   * Rows the run may judge. Ten thousand on every plan rather than the plan's
   * own cap: a run is charged for what it judges, so an absent field must not
   * silently bill a paid plan for ten times what the caller meant to ask for.
   */
  readonly limit?: number;
  /** The maximum an estimate showed and the caller confirmed: the run is never charged more. */
  readonly confirmedMaxPriceUsd?: number;
}

/**
 * Who is asking: a member, or a credential with the door's actor (null for a legacy key).
 * A run executes as the project's restricted identity and reads the asker's own protections.
 */
export type InstantEvalActor =
  | Readonly<{ kind: "member"; userId: string }>
  | Readonly<{ kind: "credential"; credential: RestCredentialPrincipal; actor: Actor | null }>;

/** One run's counters, which is all a chip and a progress bar read. */
export interface InstantEvalRunProgress {
  readonly id: string;
  readonly status: InstantEvalRunWire["status"];
  readonly total: number | null;
  readonly progress: number;
  readonly matched: number | null;
  readonly failed: number;
  readonly skipped: number;
  /** The code of the failure that ended the run, when one did. */
  readonly error: string | null;
  readonly priceUsd: number;
  readonly finishedAtMs: number | null;
}

/** A run a client claims it registered for a chip. */
export interface InstantEvalRunReference {
  readonly question: string;
  readonly target: InstantEvalTarget;
  readonly runId: string;
}

/**
 * A run the project owns, and the window its judgements were written in. Both
 * ends are widened past the run's own clock, because the service that accepted
 * the run and the worker that judged it read different ones.
 */
export interface InstantEvalRunWindow extends InstantEvalRunReference {
  readonly writtenFrom: Instant;
  readonly writtenUntil: Instant;
}

/**
 * The Instant Evals capability: one LangWatchQL statement judged as a job; every read polls what
 * the pipeline wrote.
 */

/**
 * What the install-wide usage report counts (ADR-156 section 10): runs and judgements since
 * `since`, and when the first run was. Epoch milliseconds.
 */
export interface InstantEvalUsageCount {
  readonly runs: number;
  readonly judgments: number;
  readonly firstRunAt?: number;
  /**
   * Results judged, one per question per judged text, in `eval_results` (a recall adds no row), for
   * the organizations with `release_instant_eval_results` on; absent when none has it (ADR-189).
   */
  readonly judgedResults?: number;
}

/**
 * One monitor's Instant Evals judgment of one trace, as it is recalled and kept (ADR-189 section
 * 5). The mapped texts are hashed into the key and never stored.
 */
export interface InstantEvalMonitorJudgment {
  readonly projectId: string;
  readonly monitorId: string;
  readonly traceId: string;
  /** The trace's start, epoch milliseconds: the row's partition and retention anchor. */
  readonly occurredAt: number;
  readonly question: InstantEvalQuestion;
  readonly inputs: Readonly<{
    input?: string;
    output?: string;
    contexts?: readonly string[];
    /** Other variables the judge's prompt names, such as `{{conversation}}`. */
    named?: readonly Readonly<{ name: string; text: string }>[];
  }>;
  readonly judgeModel: InstantEvalJudgeModel;
}

/** What the judge answered a monitor's judgment, as it is kept. */
export type InstantEvalMonitorJudgementAnswer = Pick<
  InstantEvalJudgement,
  "verdicts" | "skippedReason"
>;

/**
 * One project's Instant Eval runs created on one UTC day, for staff investigation reads
 * (ADR-202): counts, codes and USD only. `day` and `lastRunAt` are epoch milliseconds.
 */
export interface InstantEvalDailyRunCount {
  readonly projectId: string;
  readonly day: number;
  readonly runs: number;
  /** Rows the runs judged. */
  readonly judgedRows: number;
  /** The most rows one run of the day set out to judge. */
  readonly largestRun: number;
  readonly failedRuns: number;
  /** Failed runs by the code of the failure that ended them. */
  readonly failedByCode: readonly { readonly code: string; readonly count: number }[];
  readonly priceUsd: number;
  readonly lastRunAt: number;
}

export interface InstantEvalApi {
  /** Whether this project may run Instant Evals at all. */
  isEnabled(input: { projectId: string }): Promise<boolean>;

  /**
   * The product decision alone, whatever the deployment has configured: a
   * released project with no judge still gets the "configure a model" primer.
   */
  isReleased(input: { projectId: string }): Promise<boolean>;

  /**
   * Released or not, and what the refusal popover offers this member: the
   * organization's own switch, a word with their admin, or a word with us.
   */
  getOptInAccess(input: { projectId: string; userId: string }): Promise<InstantEvalOptInAccess>;

  /** A self-hosted organization's judge access for the checkup; no project or member is read. */
  getSelfHostedJudgeAccess(input: { organizationId: string }): Promise<SelfHostedJudgeAccess>;

  /** What is left of the organization's free allowance; null where none bounds it. */
  getFreeAllowance(input: { organizationId: string }): Promise<InstantEvalFreeAllowance>;

  /** Throws the project's organization's switch; refused where the popover offers us instead. */
  optIn(input: { projectId: string; userId: string }): Promise<InstantEvalOptInAccess>;

  /** Switches the organization's Instant Evals back off from Settings; the hosted service only. */
  optOut(input: { projectId: string; userId: string }): Promise<InstantEvalOptInAccess>;

  /** Released or not, and the organization's own switch, as a credential reads it: no member. */
  getAccessStatus(input: { projectId: string }): Promise<InstantEvalAccessStatus>;

  /**
   * Accepts a statement, holds its price against the free budget, records the
   * run and queues it. Everything after this is the pipeline's.
   */
  createRun(input: {
    projectId: string;
    actor: InstantEvalActor;
    input: InstantEvalRunInput;
  }): Promise<InstantEvalRunWire>;

  /** What the run would read and what judging it would cost, judging nothing. */
  estimateRun(input: {
    projectId: string;
    actor: InstantEvalActor;
    input: InstantEvalRunInput;
  }): Promise<InstantEvalEstimateWire>;

  /** Asks a run to stop. A run that already finished is refused by name. */
  cancelRun(input: {
    projectId: string;
    runId: string;
    requestedByUserId?: string;
  }): Promise<InstantEvalRunWire>;

  /** A few of a run's rows, with the text that was judged beside the verdict. */
  getSample(input: {
    projectId: string;
    actor: InstantEvalActor;
    runId: string;
    rows: number;
  }): Promise<InstantEvalSampleWire>;

  /** The project's runs, newest first. Empty when it has none. */
  findRuns(input: {
    projectId: string;
    limit: number;
    /** With `beforeId`: the two together are the list's cursor. */
    before?: Instant;
    beforeId?: string;
  }): Promise<InstantEvalRunWire[]>;

  getRun(input: { projectId: string; runId: string }): Promise<InstantEvalRunWire>;

  /** One page of a run's judgements. */
  getResultsPage(input: {
    projectId: string;
    runId: string;
    limit: number;
    questionId?: string;
    isMatched?: boolean;
    status?: InstantEvalJudgmentStatus;
    cursor?: string;
  }): Promise<InstantEvalResultsWire>;

  /**
   * The counters of the runs a client named, dropping ids it may not read.
   * Lenient by design: the read carrying them is the list the user is looking
   * at, and a refusal there would blank the table for a chip matching nothing.
   */
  findRunProgress(input: {
    projectId: string;
    runIds: readonly string[];
  }): Promise<InstantEvalRunProgress[]>;

  /**
   * One classification of a peer's own text rather than a run's rows, which is
   * how the trace search bar routes a sentence. A judge that cannot answer
   * skips, so the caller falls back instead of failing the read.
   */
  classify(input: {
    projectId: string;
    /** The caller's organization when it names no project; `projectId` is then its rate share. */
    organizationId?: string;
    text: string;
    questions: readonly InstantEvalQuestion[];
    /** Aborts the judgement when the caller has gone, as a hosted call's request does. */
    signal?: AbortSignal;
    /** Told what a send cost when its usage came only after the call gave it up. */
    onLateSpend?: (spend: InstantEvalLateSpend) => void;
  }): Promise<InstantEvalJudgement>;

  /**
   * One synchronous query's judged columns, texts in place: holds its price (the token budget at
   * the hold rate, or a routed query's cost ceiling at the markup, ADR-190 d13), judges, records
   * the spend once, then drops the hold. Refuses an exhausted budget or oversized query first.
   */
  judgeQuery(input: InstantEvalQueryJudgingInput): Promise<InstantEvalQueryJudging>;

  /**
   * The limits of the judge `judgeQuery` sends to, so a caller trims a conversation to them
   * before asking (Alex, 2026-10-08, round 26 CD-4). Published by the judge, never assumed.
   */
  getJudgeLimits(): InstantEvalClassifierLimits;

  /**
   * What a judgement cost LangWatch and what the customer is charged, in USD: its input tokens at
   * the listed rate, or `costNanoUsd`, the summed cost of its calls, when it was routed.
   */
  priceOf(input: { inputTokens: number; costNanoUsd?: number }): {
    costUsd: number;
    priceUsd: number;
  };

  /**
   * Main's hosted-call recorder: a Connect licence's judgements, billed to the calling key. It
   * throws where the spend spine is not registered, so the caller keeps the spend and retries.
   */
  recordSpendForHostedCalls(input: {
    projectId: string;
    virtualKeyId: string;
    inputTokens: number;
    requests: number;
    costUsd: number;
    priceUsd: number;
    occurredAt: Instant;
    /** The caller's id for this spend, the same on a retry, so it is billed once. */
    batchId?: string;
  }): Promise<void>;

  /**
   * A trace's kept results for its drawer (ADR-189 section 3): per span, question and judged
   * column the latest judged verdict, else a failed or skipped one; never a monitor's, which shows
   * from evaluation_runs. Empty without reading where `release_instant_eval_results` is off.
   */
  findResultsByTrace(input: {
    projectId: string;
    traceId: string;
    /** The trace's time window, epoch milliseconds: what prunes the partitions. */
    occurredFrom: number;
    occurredUntil: number;
  }): Promise<InstantEvalTraceResultWire[]>;

  /**
   * The usage report's figures (ADR-156, section 10), with the judge-call count read from
   * `eval_results` (ADR-189).
   */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<InstantEvalUsageCount>;

  /**
   * A monitor's kept verdict for this trace, question, judge model and mapped texts (ADR-189
   * section 5), filed under the question asked: at most one. Empty on a miss, and without
   * reading where `release_instant_eval_results` is off.
   */
  findMonitorJudgments(input: InstantEvalMonitorJudgment): Promise<InstantEvalVerdict[]>;

  /**
   * Keeps what the judge answered a monitor, as `Source = monitor` and its id (ADR-189 section 5);
   * writes nothing where `release_instant_eval_results` is off.
   */
  keepMonitorJudgment(
    input: InstantEvalMonitorJudgment & { judgement: InstantEvalMonitorJudgementAnswer },
  ): Promise<void>;

  /**
   * Runs created in `[since, until)` per project and UTC day; epoch milliseconds.
   * The projects are one organization's, read as one set.
   */
  findDailyRunCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<InstantEvalDailyRunCount[]>;
}

export const InstantEvalApi = moduleApi<InstantEvalApi>()("instant-eval");
