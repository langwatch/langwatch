/**
 * One scenario judgement's whole-call LLM leg: the judge's own verdict call, sent once per backend
 * however many criteria need it, and billed once. Criteria whose route compares the answer share a
 * send that also asks how sure it is. Only the caller's stop is rethrown.
 * @see modules/instant-eval-judge/specs/instant-eval-scenario-judge.feature
 */

import {
  INSTANT_EVAL_SCENARIO_VERDICT_TOOL,
  type InstantEvalClassification,
  type InstantEvalJudgeCostCeiling,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalScenarioJudgeCall,
  type InstantEvalSkipReason,
  type InstantEvalTextFitting,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalRateLimiter } from "../channels/instant-eval-classifier.channel.ts";
import type {
  InstantEvalLlmJudgeChannel,
  InstantEvalLlmToolCallRequest,
} from "../channels/instant-eval-llm-judge.channel.ts";
import {
  instantEvalJudgeCallCostOf,
  instantEvalJudgeLateSpendOf,
  instantEvalJudgeLlmCallWorstCaseNanoUsd,
} from "../rules/instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeLlmCallPermitOf } from "../rules/instant-eval-judge-route.rules.ts";
import { instantEvalScenarioCallWithSurenessOf } from "../rules/instant-eval-llm-sureness.rules.ts";
import {
  findInstantEvalScenarioVerdictReading,
  type InstantEvalScenarioVerdictReading,
} from "../rules/instant-eval-scenario-judge.rules.ts";

/** Which backend sends the judge's own call: its wire, model, time, effort and output cap. */
export type InstantEvalScenarioLlmVerdictCall = Pick<
  InstantEvalLlmToolCallRequest,
  "wire" | "model" | "timeoutMs" | "reasoningEffort" | "maxOutputTokens"
>;

type ScenarioLlmVerdict =
  | (Readonly<{ outcome: "read"; textFitting?: InstantEvalTextFitting }> &
      InstantEvalScenarioVerdictReading)
  | Readonly<{ outcome: "failed"; reason: InstantEvalSkipReason }>;

type ScenarioLlmVerdictInput = Readonly<{
  llmJudge: InstantEvalLlmJudgeChannel;
  limiter: InstantEvalRateLimiter;
  projectId: string;
  llmCall: InstantEvalScenarioJudgeCall["llmCall"];
  signal: AbortSignal | undefined;
  logger: Pick<Logger, "error">;
  /** A free organization's hold: the shared send holds its worst case first, or is not sent. */
  costCeiling?: InstantEvalJudgeCostCeiling | undefined;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  onLateSpend: NonNullable<InstantEvalClassification["onLateSpend"]>;
}>;

export class InstantEvalScenarioLlmVerdictService {
  private readonly sends = new Map<string, Promise<ScenarioLlmVerdict>>();
  private readonly answered = new Set<string>();
  private readonly reasonings = new Map<string, string>();

  private constructor(private readonly input: ScenarioLlmVerdictInput) {}

  static create(input: ScenarioLlmVerdictInput): InstantEvalScenarioLlmVerdictService {
    return new InstantEvalScenarioLlmVerdictService(input);
  }

  /**
   * The explanation the backend's whole call gave; empty when it sent none or did not answer, or
   * when it answered both with and without the sureness, since one could contradict the other.
   */
  explanationOf(backend: string): string {
    const sent = [true, false]
      .map((asksSureness) => sendKeyOf({ backend, asksSureness }))
      .filter((key) => this.answered.has(key));
    return sent.length === 1 ? (this.reasonings.get(sent[0]!) ?? "") : "";
  }

  /**
   * A backend's reading of the whole call. The first criterion to ask sends it and its run is
   * billed the tokens through `paid`; every later criterion reads the same answer at no cost, one
   * that needs no sureness from a send that also asked it.
   */
  read({
    backend,
    call,
    asksSureness,
    paid,
  }: {
    backend: string;
    call: InstantEvalScenarioLlmVerdictCall;
    asksSureness: boolean;
    paid: (spend: { inputTokens: number; outputTokens: number }) => void;
  }): Promise<ScenarioLlmVerdict> {
    const key = sendKeyOf({ backend, asksSureness });
    const sent = this.sends.get(key) ?? this.sends.get(sendKeyOf({ backend, asksSureness: true }));
    if (sent) return sent;
    const send = this.send({ backend, call, asksSureness, paid });
    this.sends.set(key, send);
    return send;
  }

  private async send({
    backend,
    call,
    asksSureness,
    paid,
  }: {
    backend: string;
    call: InstantEvalScenarioLlmVerdictCall;
    asksSureness: boolean;
    paid: (spend: { inputTokens: number; outputTokens: number }) => void;
  }): Promise<ScenarioLlmVerdict> {
    const { llmJudge, limiter, projectId, llmCall, signal } = this.input;
    const { user } = llmCall;
    const own = {
      system: llmCall.system,
      tools: llmCall.tools.filter((tool) => tool.name === INSTANT_EVAL_SCENARIO_VERDICT_TOOL),
    };
    const { system, tools } = asksSureness ? instantEvalScenarioCallWithSurenessOf(own) : own;
    // Unchanged when it lists no criteria or has its own field of that name, never a sureness.
    const isSurenessAsked = tools !== own.tools;
    if (tools.length === 0) return { outcome: "failed", reason: "classifier_failed" };
    const { costCeiling, table, pricing, onLateSpend } = this.input;
    const heldNanoUsd = costCeiling
      ? instantEvalJudgeLlmCallWorstCaseNanoUsd({ backend, table, pricing, system, user, tools })
      : 0;
    if (costCeiling && !(await costCeiling.hold(heldNanoUsd, signal))) {
      return { outcome: "failed", reason: "query_cost_ceiling" };
    }
    let costNanoUsd = 0;
    try {
      await limiter.acquire(instantEvalJudgeLlmCallPermitOf({ projectId, system, user }), signal);
      const answer = await llmJudge.call(
        {
          ...call,
          system,
          user,
          tools,
          forcedTool: INSTANT_EVAL_SCENARIO_VERDICT_TOOL,
          onLateUsage: (usage) =>
            onLateSpend(instantEvalJudgeLateSpendOf({ backend, ...usage, pricing })),
          // Out, its charge is unknown until it answers, so a stop keeps the whole hold.
          onSent: () => {
            costNanoUsd = heldNanoUsd;
          },
        },
        ...(signal ? [signal] : []),
      );
      const { inputTokens, outputTokens } = answer;
      paid({ inputTokens, outputTokens });
      const cost = instantEvalJudgeCallCostOf({ backend, pricing, inputTokens, outputTokens });
      const isUsageUnread = answer.outcome === "skipped" && answer.isUsageUnread === true;
      costNanoUsd = cost.outcome === "priced" && !isUsageUnread ? cost.costNanoUsd : heldNanoUsd;
      if (answer.outcome !== "answered") return { outcome: "failed", reason: answer.reason };
      const key = sendKeyOf({ backend, asksSureness });
      const read = this.readingOf({ key, input: answer.input, isSurenessAsked });
      if (read.outcome !== "read" || !answer.textFitting) return read;
      return { ...read, textFitting: answer.textFitting };
    } catch (error) {
      if (signal?.aborted) throw error;
      this.input.logger.error(
        { wire: call.wire, error },
        "Instant Evals scenario verdict call threw",
      );
      return { outcome: "failed", reason: "classifier_failed" };
    } finally {
      costCeiling?.settle({ heldNanoUsd, costNanoUsd });
    }
  }

  /** What an answer says of the criteria, and its explanation kept under the send that asked. */
  private readingOf({
    key,
    input,
    isSurenessAsked,
  }: {
    key: string;
    input: unknown;
    isSurenessAsked: boolean;
  }): ScenarioLlmVerdict {
    const reading = findInstantEvalScenarioVerdictReading(input);
    if (!reading) return { outcome: "failed", reason: "classifier_failed" };
    this.answered.add(key);
    if (reading.reasoning) this.reasonings.set(key, reading.reasoning);
    const statedPercents = isSurenessAsked ? reading.statedPercents : new Map<string, number>();
    return { outcome: "read", ...reading, statedPercents };
  }
}

function sendKeyOf({ backend, asksSureness }: { backend: string; asksSureness: boolean }): string {
  return `${asksSureness ? "sureness" : "plain"}:${backend}`;
}
