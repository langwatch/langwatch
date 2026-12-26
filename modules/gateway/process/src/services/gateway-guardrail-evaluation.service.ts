/**
 * Runs the guardrails a virtual key references and aggregates them into the single verdict the Go
 * data plane consumes. A gateway guardrail binds an evaluator, eligible only with an enabled
 * as-guardrail monitor in the same project, and that monitor carries the check run here too.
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
import { GUARDRAIL_JUDGE_LIMITS } from "@langwatch/instant-eval-judge-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { GatewayGuardrailRepository } from "../repositories/gateway-guardrail.repository.ts";
import {
  GUARDRAIL_ALLOW as ALLOW,
  type GuardrailCheckVerdict,
  guardrailFailureVerdict,
  guardrailVerdictOf,
} from "../rules/gateway-guardrail-verdict.rules.ts";

const logger = createLogger("langwatch:gateway:guardrail-evaluation");

type GuardrailCheckContent = {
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
/** The lookups have the usual one too: no evaluator is known before them. */
type CheckDeadlines = Readonly<{ usual: CheckDeadline; pii: CheckDeadline }>;

/** A fail-closed guardrail out of time has no verdict: the check answers a retryable 503. */
type GuardrailOutcome = GuardrailCheckVerdict | "deadline_exceeded";
export type GuardrailCheckAnswer =
  | Readonly<{ status: "evaluated"; verdict: GuardrailCheckVerdict }>
  | Readonly<{ status: "deadline_exceeded" }>;

export class GatewayGuardrailEvaluationService {
  private constructor(
    private readonly repository: GatewayGuardrailRepository,
    private readonly monitors: MonitorApi,
    /** Evaluation owns running a guardrail's evaluator, its deadline and its cost. */
    private readonly evaluations: Pick<
      EvaluationApi,
      "checkGuardrail" | "isPiiGuardrailSwitchedOff"
    >,
  ) {}

  static create(input: {
    repository: GatewayGuardrailRepository;
    monitors: MonitorApi;
    evaluations: Pick<EvaluationApi, "checkGuardrail" | "isPiiGuardrailSwitchedOff">;
  }): GatewayGuardrailEvaluationService {
    return new GatewayGuardrailEvaluationService(
      input.repository,
      input.monitors,
      input.evaluations,
    );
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
  }: {
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
    /** Tools and MCP servers before the messages, which grow at the end turn by turn. */
    toolsFirst?: boolean;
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

    if (direction === "request") {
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

      return { input: parts.join("\n"), output: "" };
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

    const monitorsByEvaluator = await untilAborted({
      signal: lookups,
      work: this.guardrailMonitors({
        projectId,
        evaluatorIds: guardrails.map((guardrail) => guardrail.evaluatorId),
      }),
    });

    const data = this.evaluationDataFor({ direction, content });
    // PII detection counts findings in any order; tools first repeat its pieces (ADR-213 v3).
    const piiData = this.evaluationDataFor({ direction, content, toolsFirst: true });

    return Promise.all(
      guardrails.map(async (guardrail): Promise<GuardrailOutcome> => {
        const monitor = monitorsByEvaluator.get(guardrail.evaluatorId);
        const outcome = monitor
          ? await this.runOne({
              guardrail,
              monitor,
              data: monitor.checkType === PII_DETECTION_EVALUATOR ? piiData : data,
              direction,
              projectId,
              run,
              deadline:
                monitor.checkType === PII_DETECTION_EVALUATOR ? deadlines?.pii : deadlines?.usual,
            })
          : await this.withoutMonitor({ projectId, guardrail, signal: lookups });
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
        : { status: "evaluated", verdict: { ...ALLOW, reason: joinedReasons(verdicts) || null } };
    }

    return {
      status: "evaluated",
      verdict: {
        decision: "block",
        reason: joinedReasons(blocked) || null,
        modified_content: null,
        policies_triggered: blocked.flatMap((verdict) => verdict.policies_triggered),
      },
    };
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

  /** Switched-off PII detection allows; a lost monitor, or a failed read, fails by its mode. */
  private async withoutMonitor({
    projectId,
    guardrail,
    signal,
  }: {
    projectId: string;
    guardrail: { id: string; failureMode: string; evaluatorId: string };
    signal: AbortSignal;
  }): Promise<GuardrailOutcome> {
    let isSwitchedOff: boolean;
    try {
      isSwitchedOff = await untilAborted({
        signal,
        work: this.evaluations.isPiiGuardrailSwitchedOff({
          projectId,
          evaluatorId: guardrail.evaluatorId,
        }),
      });
    } catch (error) {
      if (signal.aborted) return this.onStopped({ guardrail, signal, by: "cancelled" });
      logger.warn(
        { guardrailId: guardrail.id, projectId, error: redactedErrorOf(error) },
        "guardrail monitor lookup threw",
      );

      return guardrailFailureVerdict({ guardrail, reason: "guardrail monitor could not be read" });
    }
    if (isSwitchedOff) return ALLOW;
    return guardrailFailureVerdict({
      guardrail,
      reason: "guardrail evaluator is not enabled for guardrail execution",
    });
  }

  private async runOne({
    guardrail,
    monitor,
    data,
    direction,
    projectId,
    run,
    deadline,
  }: {
    guardrail: { id: string; name: string; failureMode: string };
    monitor: EnabledGuardrailMonitor;
    data: { input: string; output: string };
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
        evaluatorType: monitor.checkType,
        settings: (monitor.parameters ?? {}) as Record<string, unknown>,
        evaluatorVersion: monitor.evaluatorVersion ?? null,
        data,
        mappings: monitor.mappings,
        workflowId: monitor.workflowId,
        evaluatorId: monitor.evaluatorId,
        direction,
        guardrail: { id: guardrail.id, name: guardrail.name, monitorId: monitor.id },
        verdictEngine: monitor.verdictEngine ?? null,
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
      return guardrail.failureMode === "FAIL_OPEN"
        ? guardrailFailureVerdict({ guardrail, reason: "guardrail did not answer in time" })
        : "deadline_exceeded";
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

function joinedReasons(verdicts: readonly GuardrailCheckVerdict[]): string {
  return verdicts.flatMap(({ reason }) => (reason ? [reason] : [])).join("; ");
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
