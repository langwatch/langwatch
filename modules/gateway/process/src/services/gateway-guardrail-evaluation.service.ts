/**
 * Runs the guardrails a virtual key references and aggregates them into the single verdict the Go
 * data plane consumes. What a guardrail runs is its evaluator at its label, or, on one made on a
 * monitor, what the evaluator's enabled as-guardrail monitor says (ADR-282).
 */

import {
  evaluatorResultFailureOf,
  type EvaluationApi,
  type GuardrailCheckOutcome,
  redactedErrorOf,
} from "@langwatch/evaluation-contract";
import {
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GuardrailWireDirection,
} from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  GatewayGuardrailCheckRow,
  GatewayGuardrailRepository,
} from "../repositories/gateway-guardrail.repository.ts";
import { guardrailEvaluatorDataOf } from "../rules/gateway-guardrail-variables.rules.ts";
import {
  GUARDRAIL_ALLOW as ALLOW,
  type GuardrailCheckVerdict,
  guardrailFailureVerdict,
  guardrailVerdictOf,
} from "../rules/gateway-guardrail-verdict.rules.ts";
import type {
  GatewayGuardrailEvaluatorService,
  GuardrailEvaluatorRun,
} from "./gateway-guardrail-evaluator.service.ts";

const logger = createLogger("langwatch:gateway:guardrail-evaluation");

export type GuardrailCheckContent = {
  messages?: unknown;
  output?: unknown;
  chunk?: unknown;
  tools?: unknown;
  mcps?: unknown;
};

const WIRE_DIRECTION_TO_STORED: Record<GuardrailWireDirection, GatewayGuardrailDirection> = {
  request: "PRE",
  response: "POST",
  stream_chunk: "STREAM_CHUNK",
};

/**
 * How long a guardrail has (guardrails.feature, "latency budget"). PII detection takes seconds
 * (ADR-213). The data plane waits 16 s, so these limits decide; it cancels a chunk after 50 ms.
 */
const GUARDRAIL_LIMITS_MS: Record<
  GuardrailWireDirection,
  Readonly<{ usual: number; pii: number }> | undefined
> = {
  request: { usual: 800, pii: 15_000 },
  response: { usual: 5_000, pii: 15_000 },
  stream_chunk: undefined,
};
const DEADLINE_PASSED = Symbol("guardrail deadline passed");
const SIBLING_BLOCKED = Symbol("a sibling guardrail blocked");

/** When a guardrail must have answered, and the signal that aborts then. */
type CheckDeadline = Readonly<{ at: number; signal: AbortSignal; clear: () => void }>;
/** The lookups have the usual one too: no evaluator is known before them. */
type CheckDeadlines = Readonly<{ usual: CheckDeadline; pii: CheckDeadline }>;

/** A fail-closed guardrail out of time has no verdict: the check answers a retryable 503. */
type GuardrailOutcome = GuardrailCheckVerdict | "deadline_exceeded";
export type GuardrailCheckAnswer =
  | Readonly<{ status: "evaluated"; verdict: GuardrailCheckVerdict }>
  | Readonly<{ status: "deadline_exceeded" }>;

type GuardrailEvaluationDependencies = {
  repository: GatewayGuardrailRepository;
  monitors: MonitorApi;
  evaluations: Pick<EvaluationApi, "checkGuardrail">;
  guardrailEvaluators: Pick<GatewayGuardrailEvaluatorService, "readForCheck">;
};

/** What one guardrail runs, over what data, and the id its cost is recorded under. */
type RunnableGuardrailPlan = {
  kind: "runs";
  run: GuardrailEvaluatorRun;
  data: { input: string; output: string };
  mappings: unknown;
  referenceId: string;
};
type GuardrailPlan = RunnableGuardrailPlan | { kind: "refused"; reason: string };

/** A guardrail made on a monitor whose evaluator has no enabled guardrail monitor any more. */
const NO_GUARDRAIL_MONITOR: GuardrailPlan = {
  kind: "refused",
  reason: "guardrail evaluator is not enabled for guardrail execution",
};

export class GatewayGuardrailEvaluationService {
  private readonly repository: GatewayGuardrailRepository;
  private readonly monitors: MonitorApi;
  /** Evaluation owns running a guardrail's evaluator, its deadline and its cost. */
  private readonly evaluations: Pick<EvaluationApi, "checkGuardrail">;
  private readonly guardrailEvaluators: Pick<GatewayGuardrailEvaluatorService, "readForCheck">;

  private constructor({
    repository,
    monitors,
    evaluations,
    guardrailEvaluators,
  }: GuardrailEvaluationDependencies) {
    this.repository = repository;
    this.monitors = monitors;
    this.evaluations = evaluations;
    this.guardrailEvaluators = guardrailEvaluators;
  }

  static create(input: GuardrailEvaluationDependencies): GatewayGuardrailEvaluationService {
    return new GatewayGuardrailEvaluationService(input);
  }

  storedDirectionFor(direction: GuardrailWireDirection): GatewayGuardrailDirection {
    return WIRE_DIRECTION_TO_STORED[direction];
  }

  /**
   * Turn the content the data plane sent into the input/output pair evaluators
   * expect. Request-direction content carries the prompt, response and
   * stream_chunk carry generated text.
   */
  evaluationDataFor({
    direction,
    content,
    toolsFirst = false,
    readsRequest = false,
  }: {
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
    /** Tools and MCP servers before the messages, which grow at the end turn by turn. */
    toolsFirst?: boolean;
    /** Whether a check after the model call reads the request that came with the reply. */
    readsRequest?: boolean;
  }): { input: string; output: string } {
    const asText = (value: unknown): string => {
      if (value === undefined || value === null) {
        return "";
      }

      if (typeof value === "string") {
        return value;
      }

      return JSON.stringify(value);
    };

    if (direction === "request" || readsRequest) {
      // tools and mcps are part of what a request-direction guardrail is meant
      // to inspect. Scoring only the messages would let a policy that exists to
      // catch a dangerous tool call pass on an empty string.
      const parts = (
        toolsFirst
          ? [content?.tools, content?.mcps, content?.messages]
          : [content?.messages, content?.tools, content?.mcps]
      )
        .filter((part) => part !== undefined && part !== null)
        .map(asText)
        .filter((part) => part !== "");

      const output = direction === "response" ? asText(content?.output) : "";
      return { input: parts.join("\n"), output };
    }

    if (direction === "response") {
      return { input: "", output: asText(content?.output) };
    }

    return { input: "", output: asText(content?.chunk) };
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
    const guardrails = await untilAborted({
      signal: lookups,
      work: this.repository.findRunnableForCheck({
        projectId,
        ids: guardrailIds,
        direction: this.storedDirectionFor(direction),
      }),
    });
    if (guardrails.length === 0) {
      return [];
    }

    const plans = await untilAborted({
      signal: lookups,
      work: this.plansFor({ projectId, guardrails, direction, content }),
    });

    return Promise.all(
      plans.map(async ({ guardrail, plan }): Promise<GuardrailOutcome> => {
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
            : guardrailFailureVerdict({ guardrail, reason: plan.reason });
        if (outcome !== "deadline_exceeded" && outcome.decision === "block") {
          settled.abort(SIBLING_BLOCKED);
        }

        return outcome;
      }),
    );
  }

  private aggregate(outcomes: GuardrailOutcome[]): GuardrailCheckAnswer {
    const verdicts = outcomes.filter((outcome) => outcome !== "deadline_exceeded");
    const blocked = verdicts.filter((verdict) => verdict.decision === "block");
    if (blocked.length === 0) {
      return verdicts.length < outcomes.length
        ? { status: "deadline_exceeded" }
        : { status: "evaluated", verdict: ALLOW };
    }

    return {
      status: "evaluated",
      verdict: {
        decision: "block",
        reason:
          blocked
            .map((verdict) => verdict.reason)
            .filter(Boolean)
            .join("; ") || null,
        modified_content: null,
        policies_triggered: blocked.flatMap((verdict) => verdict.policies_triggered),
      },
    };
  }

  /** What each guardrail runs and reads; one that cannot run fails by its failure mode. */
  private async plansFor({
    projectId,
    guardrails,
    direction,
    content,
  }: {
    projectId: string;
    guardrails: GatewayGuardrailCheckRow[];
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
  }): Promise<{ guardrail: GatewayGuardrailCheckRow; plan: GuardrailPlan }[]> {
    const onMonitors = guardrails.filter((guardrail) => guardrail.usesMonitor);
    const monitors =
      onMonitors.length === 0
        ? new Map<string, EnabledGuardrailMonitor>()
        : await this.guardrailMonitors({
            projectId,
            evaluatorIds: onMonitors.map((guardrail) => guardrail.evaluatorId),
          });
    // PII detection counts findings in any order; tools first repeat its pieces (ADR-213 v3).
    const callFor = ({ checkType, readsRequest }: { checkType: string; readsRequest: boolean }) =>
      this.evaluationDataFor({
        direction,
        content,
        toolsFirst: checkType === PII_DETECTION_EVALUATOR,
        readsRequest,
      });

    return Promise.all(
      guardrails.map(async (guardrail) => {
        if (guardrail.usesMonitor) {
          const monitor = monitors.get(guardrail.evaluatorId);
          if (!monitor) return { guardrail, plan: NO_GUARDRAIL_MONITOR };
          const data = callFor({ checkType: monitor.checkType, readsRequest: false });
          return { guardrail, plan: monitorPlanOf({ monitor, data }) };
        }
        const reading = await this.guardrailEvaluators.readForCheck({
          projectId,
          evaluatorId: guardrail.evaluatorId,
          label: guardrail.evaluatorLabel,
        });
        if (reading.kind === "refused") return { guardrail, plan: reading };
        const { checkType } = reading.run;
        const read = guardrailEvaluatorDataOf({
          checkType,
          variables: guardrail.variables,
          call: callFor({ checkType, readsRequest: direction === "response" }),
        });
        // The guardrail itself is what a run without a monitor is recorded under.
        return { guardrail, plan: { ...reading, ...read, referenceId: guardrail.id } };
      }),
    );
  }

  private async guardrailMonitors({
    projectId,
    evaluatorIds,
  }: {
    projectId: string;
    evaluatorIds: string[];
  }): Promise<Map<string, EnabledGuardrailMonitor>> {
    const monitors = await this.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds,
    });
    const byEvaluator = new Map<string, EnabledGuardrailMonitor>();
    for (const monitor of monitors) {
      if (!byEvaluator.has(monitor.evaluatorId)) {
        byEvaluator.set(monitor.evaluatorId, monitor);
      }
    }

    return byEvaluator;
  }

  private async runOne({
    guardrail,
    plan,
    direction,
    projectId,
    run,
    deadline,
  }: {
    guardrail: { id: string; name: string; failureMode: string };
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
        { guardrailId: guardrail.id, projectId, error: redactedErrorOf(error) },
        "guardrail evaluator threw",
      );

      return guardrailFailureVerdict({ guardrail, reason: "guardrail evaluator failed to run" });
    }

    if (outcome.status === "stopped") {
      logger.warn({ guardrailId: guardrail.id, projectId }, "guardrail stopped before a verdict");

      return this.onStopped({ guardrail, signal, by: outcome.by });
    }

    return this.verdictFor({ guardrail, result: outcome.result });
  }

  /** A sibling's block decided it; a deadline is no verdict; a cancel fails by mode. */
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
      return guardrail.failureMode === "FAIL_OPEN" ? ALLOW : "deadline_exceeded";
    }

    return guardrailFailureVerdict({ guardrail, reason: "guardrail check was cancelled" });
  }

  private verdictFor({
    guardrail,
    result,
  }: {
    guardrail: { id: string; name: string; failureMode: string };
    result: SingleEvaluationResult;
  }): GuardrailCheckVerdict {
    if (result.status === "error") {
      const { kind } = evaluatorResultFailureOf(result);
      logger.warn({ guardrailId: guardrail.id, kind }, "guardrail evaluator could not run");
    }

    return guardrailVerdictOf({ guardrail, result });
  }
}

function monitorPlanOf({
  monitor,
  data,
}: {
  monitor: EnabledGuardrailMonitor;
  data: { input: string; output: string };
}): RunnableGuardrailPlan {
  return {
    kind: "runs",
    run: {
      evaluatorId: monitor.evaluatorId,
      checkType: monitor.checkType,
      settings: (monitor.parameters ?? {}) as Record<string, unknown>,
      workflowId: monitor.workflowId ?? null,
      evaluatorVersion: monitor.evaluatorVersion ?? null,
      verdictEngine: monitor.verdictEngine ?? null,
    },
    data,
    mappings: monitor.mappings,
    referenceId: monitor.id,
  };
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
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    work
      .finally(() => signal.removeEventListener("abort", onAbort))
      .then(resolve)
      .catch(reject);
  });
}
