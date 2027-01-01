/**
 * A judge that calls the caller's tools until it submits its verdict (ADR-293): at most so many
 * model calls and so long, each call priced by itself.
 * Spec: specs/model-provider-judge-with-tools.feature
 */
import {
  AiCallFailedError,
  AiContentFilteredError,
  EvaluatorConfigError,
  type FeatureDescriptor,
  findFeatureByKey,
  type JudgeMessage,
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
import { ModelProviderJudgeStructuredService } from "./model-provider-judge-structured.service.ts";

const judgeMessagesSchema = z.array(judgeMessageSchema).min(1);
export const VERDICT_TOOL = "submit_verdict";
const VERDICT_TOOL_DESCRIPTION = "Submit the judgement and end. Call it exactly once.";
const TOOL_UNUSABLE = "This tool could not be used. Judge from what you have.";
/** What a model that wrote text instead of a verdict is asked, once. */
const ASK_FOR_VERDICT = `Give your judgement now by calling the ${VERDICT_TOOL} tool.`;

/** What a loop comes to when the provider refuses tools, which only its answer tells. */
const TOOLS_REFUSED = "tools_refused";

type LoopStep = StepResult<ToolSet>;
/** What a loop ended with: the verdicts submitted, and the turns it added. */
type LoopEnd = { verdict: unknown[]; messages: ModelMessage[] };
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

/** Whether the next call may only submit: it is the last, or one has read the limit. */
function hasToEnd({
  steps,
  input: { maxSteps, maxReadTokens },
}: {
  steps: readonly JudgeStep[];
  input: Pick<ModelProviderJudgeWithToolsInput<z.ZodType>, "maxSteps" | "maxReadTokens">;
}): boolean {
  const reads = steps.map(
    ({ usage }) => usage.inputTokens + usage.cacheReadInputTokens + usage.cacheWriteInputTokens,
  );
  return steps.length >= maxSteps - 1 || reads.some((read) => read >= maxReadTokens);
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
function costOf(steps: readonly JudgeStep[]): Pick<JudgeStep, "costUsd"> {
  const costUsd = steps.reduce<number | null>(
    (sum, step) => (sum === null || step.costUsd === null ? null : sum + step.costUsd),
    0,
  );
  return { costUsd };
}

type ToolChoice = "auto" | "required" | { type: "tool"; toolName: string };

/** What a step must do: a model that cannot be forced is only asked for its verdict. */
function toolChoiceOf({ wire, isLast }: { wire: JudgeVerdictWire; isLast: boolean }): ToolChoice {
  if (wire !== "forced_tool") return "auto";
  return isLast ? { type: "tool", toolName: VERDICT_TOOL } : "required";
}

type Resolved = Awaited<ReturnType<ModelProviderExecutionHandleService["resolveWithModel"]>>;

/** The loop's first request: what every step sends, and what it is priced with. */
function loopOf({
  input,
  messages,
  resolved: { handle, model, dialect, projectRates },
  wire,
  signal,
  isPriced,
}: {
  input: ModelProviderJudgeWithToolsInput<z.ZodType>;
  messages: JudgeMessage[];
  resolved: Resolved;
  wire: JudgeVerdictWire;
  /** The run's one deadline, cut short when the caller's own signal aborts. */
  signal: AbortSignal;
  /** False when the project's rates could not be read, which leaves the calls unpriced. */
  isPriced: boolean;
}): Loop {
  const { cache } = cacheOptionOf({ input, dialect, model });
  const { temperature, deterministic, reasoningEffort, maxRetries } = input;
  const asked = wire === "asked_tool" ? `\n\n${toolLoopInstruction(VERDICT_TOOL)}` : "";
  const { messages: turns, ...prompt } = judgePromptOf({
    model,
    system: `${input.system}${asked}`,
    messages,
    ...(cache ? { cache } : {}),
    reasoningEffort,
  });
  return {
    call: {
      model: handle,
      ...prompt,
      ...(maxRetries === undefined ? {} : { maxRetries }),
      ...judgeTemperatureOptionOf({ model, temperature, deterministic }),
    },
    messages: turns,
    cache,
    model,
    wire,
    signal,
    projectRates: isPriced ? projectRates : undefined,
  };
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
    const signal = ModelProviderJudgeStructuredService.abortSignalOf(input);
    const steps: JudgeStep[] = [];
    let model = input.model ?? "";
    try {
      const { resolved, isPriced } = await Promise.race([
        this.#resolvedOf({ input, feature }),
        abortOf(signal),
      ]);
      model = resolved.model;
      if (this.#deps.isNlpServiceMissing) refuseMissingNlpService(model);
      const wire = judgeVerdictWireOf(model);
      if (wire === "json_schema") throw toolsRefused(model);
      const ended = await this.#deps.aiCallFailures.wrapAiCall({ ...feature, model }, async () => {
        refuseUnsendableMedia({ model, messages });
        const loop = loopOf({ input, messages, resolved, wire, signal, isPriced });
        const verdict = await this.#verdictOf({ input, steps, loop });
        // A verdict beside a tool that hung until the deadline came too late to count.
        signal.throwIfAborted();
        return verdict;
      });
      if (ended === TOOLS_REFUSED) throw toolsRefused(model);
      const ran = { model, ...costOf(steps) };
      if (ended.length === 0) {
        const reason = steps.length < input.maxSteps ? "no_verdict_written" : "steps_used";
        return { ...ran, outcome: "no_verdict", reason };
      }
      // The SDK parsed the verdict with the schema and types a generic one's as unknown.
      return { ...ran, outcome: "verdict", object: ended[0] as z.infer<Schema> };
    } catch (error) {
      if (signal.aborted && !input.signal?.aborted) {
        return { model, ...costOf(steps), outcome: "no_verdict", reason: "timed_out" };
      }
      throw withStepsCost({ error, ...costOf(steps) });
    }
  }

  /** The model the run asks, and whether the project's own rates could be read to price it. */
  async #resolvedOf({
    input,
    feature,
  }: {
    input: ModelProviderJudgeWithToolsInput<z.ZodType>;
    feature: FeatureDescriptor;
  }): Promise<{ resolved: Resolved; isPriced: boolean }> {
    const rules = await this.#rates.ofProject(input.projectId);
    const resolved = await this.#deps.aiCallFailures.wrapAiCall(feature, () =>
      this.#deps.execution.resolveWithModel(
        executionRequestOf({ input, projectRates: rules.readable ? rules.rates : undefined }),
      ),
    );
    return { resolved, isPriced: rules.readable };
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
      const { first, taken } = await this.#firstLoopOf({ input, loop, steps });
      if (first.verdict.length > 0 || steps.length >= input.maxSteps) return first.verdict;
      // The model wrote text and stopped, which only one that cannot be forced does.
      const asked: ModelMessage = { role: "user", content: ASK_FOR_VERDICT };
      const messages = [...taken.messages, ...first.messages, asked];
      const second = await this.#loopOf({ input, loop: { ...taken, messages }, steps });
      return second.verdict;
    } catch (error) {
      if (isToolRefusedForReasoning(error)) return TOOLS_REFUSED;
      throw error;
    }
  }

  /** The first loop, and the request the model took: a refused temperature is asked again at 1. */
  async #firstLoopOf<Schema extends z.ZodType>({
    input,
    loop,
    steps,
  }: {
    input: ModelProviderJudgeWithToolsInput<Schema>;
    loop: Loop;
    steps: JudgeStep[];
  }): Promise<{ first: LoopEnd; taken: Loop }> {
    try {
      return { first: await this.#loopOf({ input, loop, steps }), taken: loop };
    } catch (error) {
      const { temperature } = loop.call;
      const isFirst = steps.length === 0;
      if (!isFirst || temperature === undefined || !isTemperatureRefused(error)) throw error;
      const taken = { ...loop, call: { ...loop.call, temperature: 1 } };
      return { first: await this.#loopOf({ input, loop: taken, steps }), taken };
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
  }): Promise<LoopEnd> {
    loop.signal.throwIfAborted();
    let startedAt = this.#deps.clock();
    const result = await generateText({
      ...loop.call,
      messages: loop.messages,
      abortSignal: loop.signal,
      tools: this.#toolsOf({ input, steps, signal: loop.signal }),
      stopWhen: ({ steps: done }) => {
        const last = done.at(-1);
        return steps.length >= input.maxSteps || (!!last && verdictsOf(last).length > 0);
      },
      prepareStep: ({ messages }) => {
        startedAt = this.#deps.clock();
        const isLast = hasToEnd({ steps, input });
        return {
          messages: judgeTurnsMarkedOf({
            messages,
            ...(loop.cache ? { cache: loop.cache } : {}),
          }),
          ...(isLast ? { activeTools: [VERDICT_TOOL] } : {}),
          toolChoice: toolChoiceOf({ wire: loop.wire, isLast }),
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
    steps,
    signal,
  }: {
    input: ModelProviderJudgeWithToolsInput<Schema>;
    steps: readonly JudgeStep[];
    signal: AbortSignal;
  }): ToolSet {
    const given = input.tools.map((offered) => [
      offered.name,
      tool({
        description: offered.description,
        inputSchema: offered.inputSchema as FlexibleSchema<unknown>,
        // The SDK runs a tool the step did not offer, so the last step refuses it here too.
        execute: async (args: unknown, { toolCallId }: { toolCallId: string }) =>
          hasToEnd({ steps, input })
            ? TOOL_UNUSABLE
            : this.#answerOf({ offered, id: toolCallId, args, signal }),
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
  if (!costUsd) return error;
  if (AiContentFilteredError.is(error)) {
    const { featureKey, role, featureDisplayName, model } = error;
    const ran = model === undefined ? {} : { model };
    return new AiContentFilteredError({ featureKey, role, featureDisplayName, costUsd, ...ran });
  }
  if (!AiCallFailedError.is(error)) return error;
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
