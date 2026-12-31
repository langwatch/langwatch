/**
 * A judge that calls the caller's tools until it submits its verdict (ADR-293): at most so many
 * model calls and so long, each call priced by itself.
 * Spec: specs/model-provider-judge-with-tools.feature
 */
import {
  AiCallFailedError,
  EvaluatorConfigError,
  findFeatureByKey,
  judgeMessageSchema,
  type JudgeStep,
  type JudgeTool,
  type ModelCostRate,
  type ModelProviderJudgeWithToolsInput,
  type ModelProviderJudgeWithToolsResult,
} from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import {
  type FlexibleSchema,
  generateText,
  type ModelMessage,
  type StepResult,
  tool,
  type ToolSet,
} from "ai";
import { z } from "zod";

import {
  cacheOptionOf,
  executionRequestOf,
  judgeAbortSignal,
  pricedCallOf,
  refuseUnsendableMedia,
} from "../rules/judge-call.rules.ts";
import {
  isTemperatureRefused,
  type JudgePromptCache,
  judgePromptOf,
  judgeTemperatureOptionOf,
  judgeTurnsMarkedOf,
  refuseMissingNlpService,
} from "../rules/judge-structured.rules.ts";
import {
  isToolRefusedForReasoning,
  type JudgeVerdictWire,
  judgeVerdictWireOf,
  toolLoopInstruction,
} from "../rules/judge-verdict-wire.rules.ts";
import { hourCacheWritesOf } from "../rules/vercel-provider-usage.rules.ts";
import type { AiCallFailureService } from "./ai-call-failure.service.ts";
import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";
import {
  type JudgeCostRules,
  ModelProviderJudgeRatesService,
} from "./model-provider-judge-rates.service.ts";

const judgeMessagesSchema = z.array(judgeMessageSchema).min(1);
export const VERDICT_TOOL = "submit_verdict";
const VERDICT_TOOL_DESCRIPTION = "Submit the judgement and end. Call it exactly once.";
const TOOL_UNUSABLE = "This tool could not be used. Judge from what you have.";
/** What a model that wrote text instead of a verdict is asked, once. */
const ASK_FOR_VERDICT = `Give your judgement now by calling the ${VERDICT_TOOL} tool.`;

/** What a loop comes to when the provider refuses tools, which only its answer tells. */
const TOOLS_REFUSED = "tools_refused";

type LoopStep = StepResult<ToolSet>;
type LoopCall = Pick<
  Parameters<typeof generateText>[0],
  "model" | "system" | "providerOptions" | "maxRetries" | "temperature"
>;
type Loop = {
  call: LoopCall;
  messages: ModelMessage[];
  cache: JudgePromptCache | undefined;
  model: string;
  wire: JudgeVerdictWire;
  signal: AbortSignal;
  projectRates: readonly ModelCostRate[] | undefined;
};

/** The error of a model whose provider refuses tools, so no agent judge can run on it. */
function toolsRefused(model: string): EvaluatorConfigError {
  return new EvaluatorConfigError(
    "This model cannot call tools, so it cannot run an agent judge. Pick another model.",
    { meta: { reason: "model_takes_no_tools", model } },
  );
}

/** The verdict the model submitted in this step, when the schema accepted it. */
function verdictsOf(step: LoopStep): unknown[] {
  return step.toolCalls.flatMap((call) =>
    call.toolName === VERDICT_TOOL && !call.invalid ? [call.input] : [],
  );
}

/** How many tokens this call read: its whole prompt, cached or not. */
function readTokensOf(step: LoopStep): number {
  return step.usage.inputTokens ?? 0;
}

/** Rejects once the signal aborts, so a tool that never answers cannot hold the run. */
function abortOf(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** The finished steps' cost together; null when one has no price. */
function costOf(steps: readonly JudgeStep[]): number | null {
  return steps.reduce<number | null>(
    (sum, { costUsd }) => (sum === null || costUsd === null ? null : sum + costUsd),
    0,
  );
}

type JudgeWithToolsDependencies = {
  execution: Pick<ModelProviderExecutionHandleService, "resolveWithModel">;
  aiCallFailures: AiCallFailureService;
  costRules: JudgeCostRules;
  /** True on a server without the NLP service, whose proxy carries the model call. */
  isNlpServiceMissing?: boolean;
  logger: Logger;
  clock: () => number;
};

export class ModelProviderJudgeWithToolsService {
  readonly #deps: JudgeWithToolsDependencies;
  readonly #rates: ModelProviderJudgeRatesService;

  private constructor(deps: JudgeWithToolsDependencies) {
    this.#deps = deps;
    this.#rates = ModelProviderJudgeRatesService.create(deps);
  }

  static create(
    deps: Omit<JudgeWithToolsDependencies, "logger" | "clock"> &
      Partial<Pick<JudgeWithToolsDependencies, "logger" | "clock">>,
  ): ModelProviderJudgeWithToolsService {
    return new ModelProviderJudgeWithToolsService({
      ...deps,
      logger: deps.logger ?? createLogger("langwatch:model-provider:judge-with-tools"),
      clock: deps.clock ?? Date.now,
    });
  }

  async judge<Schema extends z.ZodType>(
    input: ModelProviderJudgeWithToolsInput<Schema>,
  ): Promise<ModelProviderJudgeWithToolsResult<z.infer<Schema>>> {
    const feature = findFeatureByKey(input.featureKey)[0];
    // A missing registry entry is a build-time mistake, not a customer-actionable cause.
    if (!feature) throw new Error(`${input.featureKey} feature is not registered`);
    const messages = judgeMessagesSchema.parse(input.messages);
    const deadline = AbortSignal.timeout(input.timeoutMs);
    const rules = await this.#rates.ofProject(input.projectId);
    const resolved = await this.#deps.aiCallFailures.wrapAiCall(feature, () =>
      this.#deps.execution.resolveWithModel(
        executionRequestOf({ input, projectRates: rules.readable ? rules.rates : undefined }),
      ),
    );
    const { handle, model, dialect } = resolved;
    if (this.#deps.isNlpServiceMissing) refuseMissingNlpService(model);
    const wire = judgeVerdictWireOf(model);
    if (wire === "json_schema") throw toolsRefused(model);

    const steps: JudgeStep[] = [];
    try {
      const ended = await this.#deps.aiCallFailures.wrapAiCall({ ...feature, model }, async () => {
        refuseUnsendableMedia({ model, messages });
        const { cache } = cacheOptionOf({ input, dialect, model });
        const { messages: turns, ...prompt } = judgePromptOf({
          model,
          system:
            wire === "asked_tool"
              ? `${input.system}\n\n${toolLoopInstruction(VERDICT_TOOL)}`
              : input.system,
          messages,
          ...(cache ? { cache } : {}),
          reasoningEffort: input.reasoningEffort,
        });
        const { temperature, deterministic } = input;
        const verdict = await this.#verdictOf({
          input,
          steps,
          loop: {
            call: {
              model: handle,
              ...prompt,
              ...(input.maxRetries === undefined ? {} : { maxRetries: input.maxRetries }),
              ...judgeTemperatureOptionOf({ model, temperature, deterministic }),
            },
            messages: turns,
            cache,
            model,
            wire,
            signal: judgeAbortSignal({
              timeoutMs: input.timeoutMs,
              ...(input.signal ? { signal: input.signal } : {}),
            }),
            projectRates: rules.readable ? resolved.projectRates : undefined,
          },
        });
        return verdict;
      });
      if (ended === TOOLS_REFUSED) throw toolsRefused(model);
      const ran = { model, costUsd: costOf(steps) };
      if (ended.length === 0) return { ...ran, outcome: "no_verdict", reason: "steps_used" };
      // The SDK parsed the verdict with the schema and types a generic one's as unknown.
      return { ...ran, outcome: "verdict", object: ended[0] as z.infer<Schema> };
    } catch (error) {
      if (deadline.aborted && !input.signal?.aborted) {
        return { model, costUsd: costOf(steps), outcome: "no_verdict", reason: "timed_out" };
      }
      throw withStepsCost({ error, costUsd: costOf(steps) });
    }
  }

  /** The submitted verdict; empty when the steps ran out or the model would not give one. */
  async #verdictOf<Schema extends z.ZodType>({
    input,
    loop,
    steps,
  }: {
    input: ModelProviderJudgeWithToolsInput<Schema>;
    loop: Loop;
    steps: JudgeStep[];
  }): Promise<unknown[] | typeof TOOLS_REFUSED> {
    try {
      const first = await this.#loopOf({ input, loop, steps });
      if (first.verdict.length > 0 || steps.length >= input.maxSteps) return first.verdict;
      // The model wrote text and stopped, which only one that cannot be forced does.
      const asked: ModelMessage = { role: "user", content: ASK_FOR_VERDICT };
      const messages = [...loop.messages, ...first.messages, asked];
      const second = await this.#loopOf({ input, loop: { ...loop, messages }, steps });
      return second.verdict;
    } catch (error) {
      if (isToolRefusedForReasoning(error)) return TOOLS_REFUSED;
      const { temperature } = loop.call;
      const isFirst = steps.length === 0;
      if (!isFirst || temperature === undefined || !isTemperatureRefused(error)) throw error;
      const call = { ...loop.call, temperature: 1 };
      const retried = await this.#loopOf({ input, loop: { ...loop, call }, steps });
      return retried.verdict;
    }
  }

  async #loopOf<Schema extends z.ZodType>({
    input,
    loop,
    steps,
  }: {
    input: ModelProviderJudgeWithToolsInput<Schema>;
    loop: Loop;
    steps: JudgeStep[];
  }): Promise<{ verdict: unknown[]; messages: ModelMessage[] }> {
    const isForced = loop.wire === "forced_tool";
    let startedAt = this.#deps.clock();
    const result = await generateText({
      ...loop.call,
      messages: loop.messages,
      abortSignal: loop.signal,
      tools: this.#toolsOf({ input, signal: loop.signal }),
      stopWhen: ({ steps: done }) => {
        const last = done.at(-1);
        return steps.length >= input.maxSteps || (!!last && verdictsOf(last).length > 0);
      },
      prepareStep: ({ messages, steps: done }) => {
        startedAt = this.#deps.clock();
        const last = done.at(-1);
        const hasToEnd =
          steps.length >= input.maxSteps - 1 ||
          (last !== undefined && readTokensOf(last) >= input.maxReadTokens);
        return {
          messages: judgeTurnsMarkedOf({
            messages,
            ...(loop.cache ? { cache: loop.cache } : {}),
          }),
          ...(hasToEnd ? { activeTools: [VERDICT_TOOL] } : {}),
          toolChoice: !isForced
            ? "auto"
            : hasToEnd
              ? { type: "tool", toolName: VERDICT_TOOL }
              : "required",
        };
      },
      onStepFinish: (step) => {
        const finished: JudgeStep = {
          number: steps.length + 1,
          startedAt,
          endedAt: this.#deps.clock(),
          ...pricedCallOf({
            model: loop.model,
            answered: {
              usage: step.usage,
              responseBody: step.response.body,
              hourWrites: hourCacheWritesOf(step.usage.raw),
            },
            projectRates: loop.projectRates,
          }),
          toolCalls: step.toolCalls
            .filter(({ toolName }) => toolName !== VERDICT_TOOL)
            .map(({ toolCallId, toolName }) => ({ id: toolCallId, name: toolName })),
        };
        steps.push(finished);
        input.onStep?.(finished);
      },
    });
    return {
      verdict: result.steps.flatMap(verdictsOf),
      messages: result.response.messages,
    };
  }

  /** The caller's tools and the verdict one, which has no answer and so ends the loop. */
  #toolsOf<Schema extends z.ZodType>({
    input,
    signal,
  }: {
    input: ModelProviderJudgeWithToolsInput<Schema>;
    signal: AbortSignal;
  }): ToolSet {
    const given = input.tools.map((offered) => [
      offered.name,
      tool({
        description: offered.description,
        inputSchema: offered.inputSchema as FlexibleSchema<unknown>,
        execute: (args: unknown, { toolCallId }: { toolCallId: string }) =>
          this.#answerOf({ offered, id: toolCallId, args, signal }),
      }),
    ]);
    const verdict = tool({
      description: VERDICT_TOOL_DESCRIPTION,
      inputSchema: input.schema as FlexibleSchema<unknown>,
    });
    return { ...(Object.fromEntries(given) as ToolSet), [VERDICT_TOOL]: verdict };
  }

  async #answerOf({
    offered,
    id,
    args,
    signal,
  }: {
    offered: JudgeTool;
    id: string;
    args: unknown;
    signal: AbortSignal;
  }): Promise<string> {
    try {
      return await Promise.race([offered.answer({ id, input: args, signal }), abortOf(signal)]);
    } catch (error) {
      if (signal.aborted) throw error;
      // The error can quote what the tool read, so the log keeps its name alone.
      const errorName = error instanceof Error ? error.name : "unknown";
      this.#deps.logger.warn({ tool: offered.name, errorName }, "A judge's tool failed");
      return TOOL_UNUSABLE;
    }
  }
}

/** A provider's failure with what the finished steps cost, so the run records it. */
function withStepsCost({ error, costUsd }: { error: unknown; costUsd: number | null }): unknown {
  if (!AiCallFailedError.is(error) || !costUsd) return error;
  const { featureKey, role, featureDisplayName, originalErrorMessage, model, providerStatus } =
    error;
  return new AiCallFailedError({
    featureKey,
    role,
    featureDisplayName,
    originalErrorMessage,
    retryable: error.retryable,
    ...(model === undefined ? {} : { model }),
    ...(providerStatus === undefined ? {} : { providerStatus }),
    costUsd,
  });
}
