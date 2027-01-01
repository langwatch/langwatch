/**
 * Asks an agent judge (ADR-293): the LLM judge's own question, with read-only tools to look things
 * up before the verdict, at most 8 steps and 60 seconds. Each step leaves a span in the trace.
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import { randomBytes } from "node:crypto";

import { AGENT_JUDGE_MAX_STEPS, type EvaluatorAgentEngine } from "@langwatch/evaluator-contract";
import type {
  JudgeCallSignal,
  JudgeStep,
  JudgeUsage,
  ModelProviderApi,
  ModelProviderJudgeStructuredInput,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import type { Trace } from "@langwatch/trace-contract";
import type { z } from "zod";

import { agentJudgeSpansOf } from "../../../rules/evaluation-agent-judge-span.rules.ts";
import {
  AGENT_JUDGE_TIMEOUT_MS,
  agentJudgeNoteOf,
  agentJudgeSystemOf,
  agentJudgeUnansweredOf,
  agentVerdictSchemaOf,
  evidenceOf,
} from "../../../rules/evaluation-agent-judge.rules.ts";
import {
  extractParentTraceForNlpgo,
  maxCausalityDepthOfSpans,
} from "../../../rules/evaluation-causality.rules.ts";
import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import type { LlmJudgeVerdict } from "../../../rules/evaluation-llm-judge.rules.ts";
import {
  type AgentJudgeToolbox,
  type AgentJudgeToolsDeps,
  EvaluationAgentJudgeToolsService,
} from "./evaluation-agent-judge-tools.service.ts";
import { DRAFT_MONITOR_ID } from "./evaluation-verdict-run.service.ts";

const logger = createLogger("langwatch:evaluation:agent-judge");

export type EvaluationAgentJudgeDeps = AgentJudgeToolsDeps &
  Readonly<{
    models: Pick<ModelProviderApi, "judgeWithTools">;
    /** The clock a run's span is timed by, injected for tests. */
    now?: () => number;
  }>;

type VerdictSchema = z.ZodType<LlmJudgeVerdict>;

/** The LLM judge's call as it is about to be made, and what the tools of this run may read. */
export type AgentJudgeAsk = Readonly<{
  call: ModelProviderJudgeStructuredInput<VerdictSchema>;
  engine: EvaluatorAgentEngine;
  /** What the judge is given to judge. */
  content: unknown;
  /** The version's token limit; a call that read this many has to be the last but the verdict. */
  maxTokens: number;
  monitorId: string | undefined;
  /** The judged trace; absent on a run that holds only its id, as Test it does. */
  trace: Trace | undefined;
  traceId: string | undefined;
}>;

export type AgentJudgeAnswer =
  | {
      kind: "answered";
      answered: { object: LlmJudgeVerdict; usage: JudgeUsage; costUsd: number | null };
      note: string;
    }
  | { kind: "unanswered"; result: CausedEvaluationResult };

export class EvaluationAgentJudgeService {
  static create(deps: EvaluationAgentJudgeDeps): EvaluationAgentJudgeService {
    return new EvaluationAgentJudgeService(deps, EvaluationAgentJudgeToolsService.create(deps));
  }

  private constructor(
    private readonly deps: EvaluationAgentJudgeDeps,
    private readonly toolbox: EvaluationAgentJudgeToolsService,
  ) {}

  private now(): number {
    return this.deps.now?.() ?? nowInstant().epochMilliseconds;
  }

  /** What is left of the run's 60 seconds. */
  private timeLeft(startedAt: number): number {
    return Math.max(0, AGENT_JUDGE_TIMEOUT_MS - (this.now() - startedAt));
  }

  /** The verdict and what it rests on, or the error of a run that gave none. */
  async ask(asked: AgentJudgeAsk): Promise<AgentJudgeAnswer> {
    const { call, engine, content, maxTokens, trace, traceId = trace?.trace_id } = asked;
    const { projectId, schema } = call;
    const startedAt = this.now();
    const toolbox = await Promise.race([
      this.toolbox.open({ projectId, traceId, names: engine.tools, content }),
      stoppedBy({ afterMs: AGENT_JUDGE_TIMEOUT_MS, signal: call.signal }),
    ]);
    if (toolbox === "timed_out") return unansweredOf({ reason: toolbox, costUsd: null });
    const steps: JudgeStep[] = [];
    const leave = async (outcome: string, model: string) => {
      const left = Promise.race([
        this.leaveSpans({ asked, steps, toolbox, startedAt, outcome, model }),
        stoppedBy({ afterMs: this.timeLeft(startedAt) }),
      ]);
      if ((await left) !== "timed_out") return;
      logger.warn({ projectId }, "An agent judge's spans were still being written at its deadline");
    };
    const ended = await this.deps.models
      .judgeWithTools({
        ...call,
        system: agentJudgeSystemOf(call.system),
        schema: agentVerdictSchemaOf(schema),
        tools: toolbox.tools,
        maxSteps: AGENT_JUDGE_MAX_STEPS,
        maxReadTokens: maxTokens,
        timeoutMs: Math.max(1, this.timeLeft(startedAt)),
        onStep: (step) => steps.push(step),
      })
      .catch(async (error: unknown) => {
        if (steps.length > 0) await leave("failed", call.model ?? "");
        throw error;
      });
    await leave(ended.outcome === "verdict" ? "verdict" : ended.reason, ended.model);
    if (ended.outcome === "no_verdict") return unansweredOf(ended);
    return {
      kind: "answered",
      answered: {
        object: schema.parse(ended.object),
        usage: usageOf(steps),
        costUsd: ended.costUsd,
      },
      note: agentJudgeNoteOf({
        evidence: evidenceOf({ verdict: ended.object, shown: toolbox.shown }),
        hidden: [...toolbox.hidden],
      }),
    };
  }

  /** The run's spans in the judged trace. A trace that cannot take them changes no verdict. */
  private async leaveSpans({
    asked: { call, trace, monitorId },
    steps,
    toolbox: { calls, tools },
    startedAt,
    outcome,
    model,
  }: {
    asked: AgentJudgeAsk;
    steps: readonly JudgeStep[];
    toolbox: AgentJudgeToolbox;
    startedAt: number;
    outcome: string;
    model: string;
  }): Promise<void> {
    const parent = extractParentTraceForNlpgo(trace);
    if (!parent || monitorId === undefined || monitorId === DRAFT_MONITOR_ID) return;
    const { projectId } = call;
    const spans = agentJudgeSpansOf({
      projectId,
      parent,
      depth: maxCausalityDepthOfSpans(trace?.spans),
      monitorId,
      model,
      outcome,
      steps,
      calls,
      offered: new Set(tools.map(({ name }) => name)),
      startedAt,
      endedAt: this.now(),
      newSpanId: () => randomBytes(8).toString("hex"),
    });
    try {
      for (const span of spans) await this.deps.traces.recordSpan(span);
    } catch (error) {
      logger.warn({ projectId, monitorId, error }, "Could not record an agent judge's spans");
    }
  }
}

/** The error of a run that gave no verdict, with what its finished steps cost. */
function unansweredOf({
  reason,
  costUsd,
}: Readonly<{
  reason: Parameters<typeof agentJudgeUnansweredOf>[0];
  costUsd: number | null;
}>): AgentJudgeAnswer {
  return {
    kind: "unanswered",
    result: {
      status: "error",
      error_type: "AgentJudgeUnanswered",
      traceback: [],
      ...agentJudgeUnansweredOf(reason),
      ...(costUsd === null ? {} : { cost: { currency: "USD", amount: costUsd } }),
    },
  };
}

/** Settles when the run is out of time, and rejects when its caller stops it. */
function stoppedBy({
  afterMs,
  signal,
}: Readonly<{
  afterMs: number;
  signal?: JudgeCallSignal | undefined;
}>): Promise<"timed_out"> {
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(afterMs);
    deadline.addEventListener("abort", () => resolve("timed_out"), { once: true });
    if (signal?.aborted) reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

const NO_USAGE: JudgeUsage = {
  inputTokens: 0,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

/** What the run's calls used together. */
function usageOf(steps: readonly JudgeStep[]): JudgeUsage {
  return steps.reduce(
    (sum, { usage }) => ({
      inputTokens: sum.inputTokens + usage.inputTokens,
      cacheReadInputTokens: sum.cacheReadInputTokens + usage.cacheReadInputTokens,
      cacheWriteInputTokens: sum.cacheWriteInputTokens + usage.cacheWriteInputTokens,
      outputTokens: sum.outputTokens + usage.outputTokens,
      reasoningTokens: sum.reasoningTokens + usage.reasoningTokens,
    }),
    NO_USAGE,
  );
}
