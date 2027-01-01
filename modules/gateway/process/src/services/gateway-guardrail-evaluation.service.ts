/**
 * Runs the guardrails a virtual key references and aggregates them into the single verdict the Go
 * data plane consumes, within each one's deadline. GatewayGuardrailPlanService decides what each
 * one runs (ADR-285).
 */

import {
  evaluatorResultFailureOf,
  type EvaluationApi,
  type GuardrailCheckOutcome,
  holdsKeyText,
} from "@langwatch/evaluation-contract";
import {
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { GuardrailWireDirection } from "@langwatch/gateway-contract";
import { GUARDRAIL_JUDGE_LIMITS } from "@langwatch/instant-eval-judge-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger, withholdWhere } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  GatewayGuardrailCheckRow,
  GatewayGuardrailRepository,
} from "../repositories/gateway-guardrail.repository.ts";
import {
  GUARDRAIL_CHECKED_DIRECTIONS,
  type GuardrailCheckContent,
} from "../rules/gateway-guardrail-variables.rules.ts";
import {
  GUARDRAIL_ALLOW as ALLOW,
  type GuardrailCheckVerdict,
  guardrailFailureVerdict,
  guardrailVerdictOf,
} from "../rules/gateway-guardrail-verdict.rules.ts";
import type { GatewayGuardrailEvaluatorService } from "./gateway-guardrail-evaluator.service.ts";
import {
  GatewayGuardrailPlanService,
  type GuardrailPlan,
  type RunnableGuardrailPlan,
} from "./gateway-guardrail-plan.service.ts";

const logger = createLogger("langwatch:gateway:guardrail-evaluation");

/**
 * How long a guardrail has (guardrails.feature, "latency budget"), its retry included. PII
 * detection has longer (ADR-213). The data plane waits 16 s, so these limits decide; it cancels a
 * chunk after 50 ms.
 */
const GUARDRAIL_LIMITS_MS: Record<
  GuardrailWireDirection,
  Readonly<{ usual: number; pii: number }> | undefined
> = {
  request: { usual: GUARDRAIL_JUDGE_LIMITS.totalMs, pii: 15_000 },
  response: { usual: GUARDRAIL_JUDGE_LIMITS.totalMs, pii: 15_000 },
  stream_chunk: undefined,
};
const DEADLINE_PASSED = Symbol("guardrail deadline passed");
const SIBLING_BLOCKED = Symbol("a sibling guardrail blocked");

/** When a guardrail must have answered, and the signal that aborts then. */
type CheckDeadline = Readonly<{ at: number; signal: AbortSignal; clear: () => void }>;
/** Finding the guardrails and their evaluators has the usual one: no evaluator is known yet. */
type CheckDeadlines = Readonly<{ usual: CheckDeadline; pii: CheckDeadline }>;

/** A fail-closed guardrail out of time, not read or not run has no verdict: a retryable 503. */
type GuardrailOutcome = GuardrailCheckVerdict | "deadline_exceeded";
export type GuardrailCheckAnswer =
  | Readonly<{ status: "evaluated"; verdict: GuardrailCheckVerdict }>
  | Readonly<{ status: "deadline_exceeded" }>;

type GuardrailEvaluationDependencies = {
  repository: GatewayGuardrailRepository;
  monitors: MonitorApi;
  evaluations: Pick<EvaluationApi, "checkGuardrail" | "isPiiGuardrailSwitchedOff">;
  guardrailEvaluators: Pick<GatewayGuardrailEvaluatorService, "readForCheck">;
};

export class GatewayGuardrailEvaluationService {
  private readonly repository: GatewayGuardrailRepository;
  /** Evaluation owns running a guardrail's evaluator, its deadline and its cost. */
  private readonly evaluations: Pick<EvaluationApi, "checkGuardrail">;
  private readonly plans: GatewayGuardrailPlanService;

  private constructor({
    repository,
    monitors,
    evaluations,
    guardrailEvaluators,
  }: GuardrailEvaluationDependencies) {
    this.repository = repository;
    this.evaluations = evaluations;
    this.plans = GatewayGuardrailPlanService.create({ monitors, evaluations, guardrailEvaluators });
  }

  static create(input: GuardrailEvaluationDependencies): GatewayGuardrailEvaluationService {
    return new GatewayGuardrailEvaluationService(input);
  }

  /**
   * The first block or the caller's own abort stops every evaluator still running. On a request or
   * a response each guardrail also has a deadline, and the answer waits for the last one: a block
   * PII detection finds late still wins over a guardrail that ran out of time before it.
   */
  async check({
    projectId,
    guardrailIds,
    direction,
    content,
    signal,
  }: {
    projectId: string;
    guardrailIds: string[];
    direction: GuardrailWireDirection;
    content?: GuardrailCheckContent;
    signal?: AbortSignal | undefined;
  }): Promise<GuardrailCheckAnswer> {
    if (guardrailIds.length === 0) {
      return { status: "evaluated", verdict: ALLOW };
    }

    const settled = new AbortController();
    const run = signal ? AbortSignal.any([settled.signal, signal]) : settled.signal;
    const limits = GUARDRAIL_LIMITS_MS[direction];
    const deadlines = limits && {
      usual: startDeadline(limits.usual),
      pii: startDeadline(limits.pii),
    };
    const lookups = stoppedBy({ run, deadline: deadlines?.usual });

    try {
      const outcomes = await this.runAll({
        projectId,
        guardrailIds,
        direction,
        content,
        run,
        lookups,
        settled,
        deadlines,
      });

      return this.aggregate(outcomes);
    } catch (error) {
      // Stopped before any failure mode was known: never an allow, so a retryable 503.
      if (lookups.aborted) return { status: "deadline_exceeded" };
      throw error;
    } finally {
      deadlines?.usual.clear();
      deadlines?.pii.clear();
    }
  }

  private async runAll({
    projectId,
    guardrailIds,
    direction,
    content,
    run,
    lookups,
    settled,
    deadlines,
  }: {
    projectId: string;
    guardrailIds: string[];
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
    run: AbortSignal;
    lookups: AbortSignal;
    settled: AbortController;
    deadlines: CheckDeadlines | undefined;
  }): Promise<GuardrailOutcome[]> {
    const rows = await untilAborted({
      signal: lookups,
      work: this.repository.findRunnableForCheck({
        projectId,
        ids: guardrailIds,
        directions: GUARDRAIL_CHECKED_DIRECTIONS[direction],
      }),
    });
    // A guardrail on streamed chunks always lets the answer through when it has no verdict.
    const guardrails = rows.map((row) =>
      row.direction === "STREAM_CHUNK" ? { ...row, failureMode: "FAIL_OPEN" } : row,
    );
    const plans = this.plans.plansFor({ projectId, guardrails, direction, content });

    return Promise.all(
      plans.map(async ({ guardrail, plan: planning }): Promise<GuardrailOutcome> => {
        const plan = await this.planBefore({ guardrail, projectId, planning, signal: lookups });
        const outcome =
          plan.kind === "runs"
            ? await this.runOne({
                guardrail,
                plan,
                direction,
                projectId,
                run,
                deadline:
                  plan.run.checkType === PII_DETECTION_EVALUATOR
                    ? deadlines?.pii
                    : deadlines?.usual,
              })
            : plan.outcome;
        if (outcome !== "deadline_exceeded" && isJudgedBlock(outcome)) {
          settled.abort(SIBLING_BLOCKED);
        }

        return outcome;
      }),
    );
  }

  /** What the guardrail runs, or what it answers when that is not known in time or cannot run. */
  private async planBefore({
    guardrail,
    projectId,
    planning,
    signal,
  }: {
    guardrail: { id: string; failureMode: string };
    projectId: string;
    planning: Promise<GuardrailPlan>;
    signal: AbortSignal;
  }): Promise<RunnableGuardrailPlan | { kind: "answered"; outcome: GuardrailOutcome }> {
    try {
      const plan = await untilAborted({ signal, work: planning });
      if (plan.kind === "runs") return plan;
      if (plan.kind === "switched_off") return { kind: "answered", outcome: ALLOW };
      return {
        kind: "answered",
        outcome: guardrailFailureVerdict({ guardrail, reason: plan.reason }),
      };
    } catch (error) {
      if (signal.aborted) {
        return {
          kind: "answered",
          outcome: this.onStopped({ guardrail, signal, by: "cancelled" }),
        };
      }
      logger.warn(
        {
          guardrailId: guardrail.id,
          projectId,
          error: withholdWhere({ error, holds: holdsKeyText }),
        },
        "guardrail evaluator could not be read",
      );
      return {
        kind: "answered",
        outcome: noVerdictOf({ guardrail, reason: "guardrail evaluator could not be read" }),
      };
    }
  }

  private aggregate(outcomes: GuardrailOutcome[]): GuardrailCheckAnswer {
    const verdicts = outcomes.filter((outcome) => outcome !== "deadline_exceeded");
    const judged = verdicts.filter(isJudgedBlock);
    const unjudged = verdicts.filter((verdict) => verdict.no_verdict);
    const blocked = judged.length > 0 ? judged : unjudged;
    if (blocked.length === 0) {
      return verdicts.length < outcomes.length
        ? { status: "deadline_exceeded" }
        : {
            status: "evaluated",
            verdict: {
              ...ALLOW,
              reason: joinedReasons(verdicts) || null,
              failed_open: verdicts.flatMap((verdict) => verdict.failed_open),
            },
          };
    }

    return {
      status: "evaluated",
      verdict: {
        decision: "block",
        reason: joinedReasons(blocked) || null,
        modified_content: null,
        policies_triggered: blocked.flatMap((verdict) => verdict.policies_triggered),
        ...(judged.length === 0 && { no_verdict: true as const }),
        ...(judged.length === 0 &&
          unjudged.every((verdict) => verdict.retryable) && { retryable: true as const }),
        failed_open: [],
      },
    };
  }

  private async runOne({
    guardrail,
    plan,
    direction,
    projectId,
    run,
    deadline,
  }: {
    guardrail: GatewayGuardrailCheckRow;
    plan: RunnableGuardrailPlan;
    direction: GuardrailWireDirection;
    projectId: string;
    run: AbortSignal;
    deadline: CheckDeadline | undefined;
  }): Promise<GuardrailOutcome> {
    const signal = stoppedBy({ run, deadline });
    if (signal.aborted) return this.onStopped({ guardrail, signal, by: "cancelled" });

    let outcome: GuardrailCheckOutcome;
    try {
      outcome = await this.evaluations.checkGuardrail({
        projectId,
        evaluatorType: plan.run.checkType,
        settings: plan.run.settings,
        evaluatorVersion: plan.run.evaluatorVersion,
        data: plan.data,
        mappings: plan.mappings,
        workflowId: plan.run.workflowId,
        evaluatorId: plan.run.evaluatorId,
        direction,
        guardrail: { id: guardrail.id, name: guardrail.name, monitorId: plan.referenceId },
        verdictEngine: plan.run.verdictEngine,
        signal,
        deadlineMs:
          deadline === undefined
            ? undefined
            : Math.max(0, deadline.at - nowInstant().epochMilliseconds),
      });
    } catch (error) {
      logger.warn(
        {
          guardrailId: guardrail.id,
          projectId,
          error: withholdWhere({ error, holds: holdsKeyText }),
        },
        "guardrail evaluator threw",
      );

      return noVerdictOf({ guardrail, reason: "guardrail evaluator failed to run" });
    }

    if (outcome.status === "stopped") {
      logger.warn({ guardrailId: guardrail.id, projectId }, "guardrail stopped before a verdict");

      return this.onStopped({ guardrail, signal, by: outcome.by });
    }

    return this.verdictFor({
      guardrail,
      checkType: plan.run.checkType,
      direction,
      result: outcome.result,
    });
  }

  /** A sibling's block decided it; a deadline passes or has no verdict; a cancel fails by mode. */
  private onStopped({
    guardrail,
    signal,
    by,
  }: {
    guardrail: { id: string; failureMode: string };
    signal: AbortSignal;
    by: "deadline" | "cancelled";
  }): GuardrailOutcome {
    if (signal.reason === SIBLING_BLOCKED) return ALLOW;
    if (by === "deadline" || signal.reason === DEADLINE_PASSED) {
      return noVerdictOf({ guardrail, reason: "guardrail did not answer in time" });
    }

    return guardrailFailureVerdict({ guardrail, reason: "guardrail check was cancelled" });
  }

  private verdictFor({
    guardrail,
    checkType,
    direction,
    result,
  }: {
    guardrail: GatewayGuardrailCheckRow;
    checkType: string;
    direction: GuardrailWireDirection;
    result: SingleEvaluationResult;
  }): GuardrailOutcome {
    if (result.status === "error") {
      const { cause, kind, hint } = evaluatorResultFailureOf(result);
      logger.warn({ guardrailId: guardrail.id, kind }, "guardrail evaluator could not run");
      // Ours to fix: without a reason the gateway logs the refusal as a platform fault.
      if (cause === "evaluator_internal_error") return noVerdictOf({ guardrail, reason: hint });
    }

    return guardrailVerdictOf({ guardrail, checkType, direction, result });
  }
}

/** A guardrail decided on the block, so no other verdict can change the answer. */
function isJudgedBlock(verdict: GuardrailCheckVerdict): boolean {
  return verdict.decision === "block" && !verdict.no_verdict;
}

function joinedReasons(verdicts: readonly GuardrailCheckVerdict[]): string {
  return verdicts.flatMap(({ reason }) => (reason ? [reason] : [])).join("; ");
}

/** Nothing is wrong with the call itself, so a fail-closed caller may send it again. */
function noVerdictOf({
  guardrail,
  reason,
}: {
  guardrail: { id: string; failureMode: string };
  reason: string;
}): GuardrailOutcome {
  return guardrail.failureMode === "FAIL_OPEN"
    ? guardrailFailureVerdict({ guardrail, reason })
    : "deadline_exceeded";
}

function startDeadline(afterMs: number): CheckDeadline {
  const passed = new AbortController();
  const timer = setTimeout(() => passed.abort(DEADLINE_PASSED), afterMs);
  return {
    at: nowInstant().epochMilliseconds + afterMs,
    signal: passed.signal,
    clear: () => clearTimeout(timer),
  };
}

function stoppedBy({
  run,
  deadline,
}: {
  run: AbortSignal;
  deadline: CheckDeadline | undefined;
}): AbortSignal {
  return deadline ? AbortSignal.any([run, deadline.signal]) : run;
}

/** Settles with the work, or rejects as soon as the signal aborts even if the work ignores it. */
function untilAborted<T>({ work, signal }: { work: Promise<T>; signal: AbortSignal }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work
      .finally(() => signal.removeEventListener("abort", onAbort))
      .then(resolve)
      .catch(reject);
    if (signal.aborted) onAbort();
  });
}
