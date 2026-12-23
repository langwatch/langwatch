/**
 * One structured judge call for online evaluations (ADR-236): the verdict parsed by the caller's
 * schema, the usage, the model that ran and the cost.
 * Spec: specs/model-provider-judge-structured.feature
 */
import {
  AiCallFailedError,
  findFeatureByKey,
  getStaticModelCostRates,
  judgeMessageSchema,
  type JudgeMessage,
  ModelInputUnsupportedError,
  modelCostRatesOf,
  type ModelCost,
  type ModelCostRate,
  type ModelProviderJudgeStructuredInput,
  type ModelProviderJudgeStructuredResult,
  type SpendOnlineEvaluation,
} from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { generateText, tool } from "ai";
import { z } from "zod";

import type { ExecutionDialect } from "../rules/execution-handle.rules.ts";
import {
  judgeCostOf,
  judgeInvalidVerdictReasonOf,
  judgePromptOf,
  type JudgePromptCache,
  judgeTemperatureOptionOf,
  judgeUsageOf,
  unreadableMediaKindsOf,
  unsendableAudioMediaTypesOf,
} from "../rules/judge-structured.rules.ts";
import { hourCacheWritesOf } from "../rules/vercel-provider-usage.rules.ts";
import type { AiCallFailureService } from "./ai-call-failure.service.ts";
import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";

const judgeMessagesSchema = z.array(judgeMessageSchema).min(1);
const VERDICT_TOOL = "submit_verdict";
const VERDICT_TOOL_DESCRIPTION = "Submit the judgement. Call it exactly once.";

/** The project's stored cost rules, read to price the call ahead of the catalogue. */
export interface JudgeCostRules {
  listCosts(input: { projectId: string }): Promise<ModelCost[]>;
}

/** Refuses media the call cannot carry or the model cannot read, before the provider is asked. */
function refuseUnsendableMedia({
  model,
  messages,
}: {
  model: string;
  messages: readonly JudgeMessage[];
}): void {
  const mediaTypes = unsendableAudioMediaTypesOf(messages);
  if (mediaTypes.length > 0) {
    throw new ModelInputUnsupportedError({ model, kinds: ["audio"], mediaTypes });
  }
  const kinds = unreadableMediaKindsOf({ model, messages });
  if (kinds.length > 0) throw new ModelInputUnsupportedError({ model, kinds });
}

/** The call's deadline, cut short when the caller's own signal aborts first. */
function judgeAbortSignal({
  timeoutMs,
  signal,
}: Pick<ModelProviderJudgeStructuredInput<z.ZodType>, "timeoutMs" | "signal">): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  if (!signal) return deadline;
  const controller = new AbortController();
  const abort = (reason: unknown) => controller.abort(reason);
  if (signal.aborted) abort(signal.reason);
  signal.addEventListener("abort", () => abort(signal.reason), { once: true });
  deadline.addEventListener("abort", () => abort(deadline.reason), { once: true });
  return controller.signal;
}

/** What the execution handle is asked: a cache marker prefers the Messages route (ADR-249). */
function executionRequestOf(input: ModelProviderJudgeStructuredInput<z.ZodType>): {
  projectId: string;
  featureKey: string;
  model?: string;
  preferMessagesDialect?: boolean;
  onlineEvaluation?: SpendOnlineEvaluation | undefined;
} {
  return {
    projectId: input.projectId,
    featureKey: input.featureKey,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.promptCache?.ttl ? { preferMessagesDialect: true } : {}),
    ...(input.onlineEvaluation ? { onlineEvaluation: input.onlineEvaluation } : {}),
  };
}

/** The call's prompt-cache request, when it asked for one. */
function cacheOptionOf({
  input,
  dialect,
  model,
}: {
  input: ModelProviderJudgeStructuredInput<z.ZodType>;
  dialect: ExecutionDialect;
  model: string;
}): { cache?: JudgePromptCache } {
  const promptCache = input.promptCache;
  if (!promptCache) return {};
  const ttl = promptCache.ttl === undefined ? {} : { ttl: promptCache.ttl };
  return { cache: { dialect, model, key: promptCache.key, ...ttl } };
}

type JudgeStructuredDependencies = {
  execution: Pick<ModelProviderExecutionHandleService, "resolveWithModel">;
  aiCallFailures: AiCallFailureService;
  costRules: JudgeCostRules;
  logger: Logger;
};

export class ModelProviderJudgeStructuredService {
  static create(
    input: Omit<JudgeStructuredDependencies, "logger"> & { logger?: Logger },
  ): ModelProviderJudgeStructuredService {
    return new ModelProviderJudgeStructuredService({
      ...input,
      logger: input.logger ?? createLogger("langwatch:model-provider:judge-structured"),
    });
  }

  private readonly execution: JudgeStructuredDependencies["execution"];
  private readonly aiCallFailures: AiCallFailureService;
  private readonly costRules: JudgeCostRules;
  private readonly logger: Logger;

  private constructor(dependencies: JudgeStructuredDependencies) {
    this.execution = dependencies.execution;
    this.aiCallFailures = dependencies.aiCallFailures;
    this.costRules = dependencies.costRules;
    this.logger = dependencies.logger;
  }

  async judge<Schema extends z.ZodType>(
    input: ModelProviderJudgeStructuredInput<Schema>,
  ): Promise<ModelProviderJudgeStructuredResult<z.infer<Schema>>> {
    const feature = findFeatureByKey(input.featureKey)[0];
    // A missing registry entry is a build-time mistake, not a customer-actionable cause.
    if (!feature) throw new Error(`${input.featureKey} feature is not registered`);
    const messages = judgeMessagesSchema.parse(input.messages);

    const answered = await this.aiCallFailures.wrapAiCall(feature, async () => {
      const { handle, model, dialect } = await this.execution.resolveWithModel(
        executionRequestOf(input),
      );
      refuseUnsendableMedia({ model, messages });
      const cacheOption = cacheOptionOf({ input, dialect, model });

      // A forced tool call carries the schema on every OpenAI-compatible wire; a JSON response
      // format does not (the proxy handle drops it without structured outputs), see ADR-236.
      const result = await generateText({
        model: handle,
        ...judgePromptOf({ model, system: input.system, messages, ...cacheOption }),
        tools: {
          [VERDICT_TOOL]: tool({
            description: VERDICT_TOOL_DESCRIPTION,
            inputSchema: input.schema,
          }),
        },
        toolChoice: { type: "tool", toolName: VERDICT_TOOL },
        abortSignal: judgeAbortSignal(input),
        ...(input.maxRetries === undefined ? {} : { maxRetries: input.maxRetries }),
        ...judgeTemperatureOptionOf({
          model,
          temperature: input.temperature,
          deterministic: input.deterministic,
        }),
      });
      const verdict = result.toolCalls.find((call) => call.toolName === VERDICT_TOOL);
      const hourWrites = hourCacheWritesOf(result.usage.raw);
      return { model, verdict, usage: result.usage, hourWrites };
    });
    // The model answered: a missing or invalid verdict is its answer, not a passing failure.
    const { verdict } = answered;
    if (!verdict || verdict.invalid) {
      const reason = verdict?.invalid
        ? judgeInvalidVerdictReasonOf(verdict.error)
        : "The judge model answered without calling the verdict tool";
      this.logger.warn({ featureKey: feature.key, reason }, "The judge gave no valid verdict");
      throw new AiCallFailedError({
        featureKey: feature.key,
        role: feature.role,
        featureDisplayName: feature.displayName,
        originalErrorMessage: reason.split("\n")[0]!.slice(0, 600),
        retryable: false,
      });
    }
    // The SDK parsed the arguments with the schema and types a generic one's as unknown.
    const object = verdict.input as z.infer<Schema>;

    const usage = judgeUsageOf(answered.usage);
    const projectRates = await this.projectRates(input.projectId);
    const cost = projectRates.readable
      ? judgeCostOf({
          model: answered.model,
          usage,
          cacheWrite1hTokens: answered.hourWrites,
          projectRates: projectRates.rates,
          catalogueRates: getStaticModelCostRates(),
        })
      : undefined;
    const costUsd = cost?.priced ? cost.usd : null;
    return { object, model: answered.model, usage, costUsd };
  }

  /**
   * An unreadable rule set leaves the call unpriced, never failed: a project rule may name the
   * model, and the catalogue price would then be wrong.
   */
  private async projectRates(
    projectId: string,
  ): Promise<{ readable: true; rates: ModelCostRate[] } | { readable: false }> {
    try {
      return {
        readable: true,
        rates: modelCostRatesOf(await this.costRules.listCosts({ projectId })),
      };
    } catch (error) {
      this.logger.warn({ projectId, error }, "custom model costs unreadable; judge call unpriced");
      return { readable: false };
    }
  }
}
