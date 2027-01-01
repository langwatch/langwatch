/**
 * One structured judge call for online evaluations (ADR-236): the verdict parsed by the caller's
 * schema, the usage, the model that ran and the cost.
 * Spec: specs/model-provider-judge-structured.feature
 */
import {
  AiCallFailedError,
  findFeatureByKey,
  judgeMessageSchema,
  type ModelProviderJudgeStructuredInput,
  type ModelProviderJudgeStructuredResult,
} from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import {
  type FinishReason,
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  Output,
  tool,
} from "ai";
import { z } from "zod";

import {
  cacheOptionOf,
  executionRequestOf,
  pricedCallOf,
  refuseUnsendableMedia,
} from "../rules/judge-call.rules.ts";
import {
  judgeInvalidVerdictReasonOf,
  judgePromptOf,
  judgeTemperatureOptionOf,
  isTemperatureRefused,
  refuseMissingNlpService,
} from "../rules/judge-structured.rules.ts";
import {
  askedToolInstruction,
  isToolRefusedForReasoning,
  judgeVerdictWireOf,
  type JudgeVerdictWire,
} from "../rules/judge-verdict-wire.rules.ts";
import { hourCacheWritesOf } from "../rules/vercel-provider-usage.rules.ts";
import type { AiCallFailureService } from "./ai-call-failure.service.ts";
import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";
import {
  type JudgeCostRules,
  ModelProviderJudgeRatesService,
} from "./model-provider-judge-rates.service.ts";

const judgeMessagesSchema = z.array(judgeMessageSchema).min(1);
const VERDICT_TOOL = "submit_verdict";
const VERDICT_TOOL_DESCRIPTION = "Submit the judgement. Call it exactly once.";

/** What the model answered: the parsed verdict, why the schema refused it, or none at all. */
type JudgeAnswer = {
  verdict:
    | { kind: "given"; object: unknown }
    | { kind: "refused"; error: unknown }
    | { kind: "missing"; reason: string };
  usage: LanguageModelUsage | undefined;
  /** The provider's own answer, which reports what the SDK's usage leaves out. */
  responseBody?: unknown;
};

/** Everything one judge call sends beside its schema and how the verdict comes back. */
type JudgeCall = { model: LanguageModel } & ReturnType<typeof judgePromptOf> &
  Pick<Parameters<typeof generateText>[0], "abortSignal" | "maxRetries" | "temperature">;

/** Why an answer the provider ended holds no verdict; evaluations read the cause in this text. */
function missingVerdictReasonOf({
  finishReason,
  otherwise,
}: {
  finishReason: FinishReason;
  otherwise: string;
}): string {
  if (finishReason === "content-filter") {
    return "The provider's content filter stopped the judge model's answer";
  }
  return finishReason === "length"
    ? "The judge model's answer was cut short at its output limit, so it holds no verdict"
    : otherwise;
}

/** The verdict as the arguments of one tool call, forced where the model accepts that. */
async function verdictByTool({
  call,
  schema,
  isForced,
}: {
  call: JudgeCall;
  schema: z.ZodType;
  isForced: boolean;
}): Promise<JudgeAnswer> {
  const result = await generateText({
    ...call,
    tools: { [VERDICT_TOOL]: tool({ description: VERDICT_TOOL_DESCRIPTION, inputSchema: schema }) },
    toolChoice: isForced ? { type: "tool", toolName: VERDICT_TOOL } : "auto",
  });
  const called = result.toolCalls.find(({ toolName }) => toolName === VERDICT_TOOL);
  if (!called) {
    const reason = missingVerdictReasonOf({
      finishReason: result.finishReason,
      otherwise: "The judge model answered without calling the verdict tool",
    });
    return { verdict: { kind: "missing", reason }, usage: result.usage };
  }
  return {
    responseBody: result.response.body,
    verdict: called.invalid
      ? { kind: "refused", error: called.error }
      : { kind: "given", object: called.input },
    usage: result.usage,
  };
}

/** The verdict as the answer's own JSON, for a model that refuses tools. */
async function verdictByJson({
  call,
  schema,
}: {
  call: JudgeCall;
  schema: z.ZodType;
}): Promise<JudgeAnswer> {
  try {
    const result = await generateText({
      ...call,
      output: Output.object({ schema, name: VERDICT_TOOL }),
    });
    // The SDK reads the JSON only from an answer that ended by itself, and throws on any other.
    if (result.finishReason !== "stop") {
      const reason = missingVerdictReasonOf({
        finishReason: result.finishReason,
        otherwise: "The judge model stopped early and returned no verdict",
      });
      return { verdict: { kind: "missing", reason }, usage: result.usage };
    }
    return {
      verdict: { kind: "given", object: result.output },
      usage: result.usage,
      responseBody: result.response.body,
    };
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error)) throw error;
    return { verdict: { kind: "refused", error }, usage: error.usage };
  }
}

/** The system turn, ending in the instruction to call the tool when nothing else forces it. */
function systemFor({ system, wire }: { system: string; wire: JudgeVerdictWire }): string {
  return wire === "asked_tool" ? `${system}\n\n${askedToolInstruction(VERDICT_TOOL)}` : system;
}

type JudgeStructuredDependencies = {
  execution: Pick<ModelProviderExecutionHandleService, "resolveWithModel">;
  aiCallFailures: AiCallFailureService;
  costRules: JudgeCostRules;
  /** True on a server without the NLP service, whose proxy carries the model call. */
  isNlpServiceMissing?: boolean;
  logger: Logger;
  /** How many temperature refusals are remembered; unset, the last 1000. */
  temperatureRefusalLimit?: number;
};

const TEMPERATURE_REFUSAL_LIMIT = 1_000;

export class ModelProviderJudgeStructuredService {
  /** The call's deadline, cut short when the caller's own signal aborts first. */
  static abortSignalOf({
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
  private readonly rates: ModelProviderJudgeRatesService;
  private readonly isNlpServiceMissing: boolean;
  private readonly logger: Logger;
  private readonly temperatureRefusalLimit: number;
  /** The project and model pairs that refused a temperature, oldest first. */
  private readonly temperatureRefusals = new Set<string>();

  private constructor(dependencies: JudgeStructuredDependencies) {
    this.execution = dependencies.execution;
    this.aiCallFailures = dependencies.aiCallFailures;
    this.rates = ModelProviderJudgeRatesService.create(dependencies);
    this.isNlpServiceMissing = dependencies.isNlpServiceMissing ?? false;
    this.logger = dependencies.logger;
    this.temperatureRefusalLimit =
      dependencies.temperatureRefusalLimit ?? TEMPERATURE_REFUSAL_LIMIT;
  }

  async judge<Schema extends z.ZodType>(
    input: ModelProviderJudgeStructuredInput<Schema>,
  ): Promise<ModelProviderJudgeStructuredResult<z.infer<Schema>>> {
    const feature = findFeatureByKey(input.featureKey)[0];
    // A missing registry entry is a build-time mistake, not a customer-actionable cause.
    if (!feature) throw new Error(`${input.featureKey} feature is not registered`);
    const messages = judgeMessagesSchema.parse(input.messages);

    const rules = await this.rates.ofProject(input.projectId);
    const resolved = await this.aiCallFailures.wrapAiCall(feature, () =>
      this.execution.resolveWithModel(
        executionRequestOf({ input, projectRates: rules.readable ? rules.rates : undefined }),
      ),
    );
    const { handle, model, dialect } = resolved;
    if (this.isNlpServiceMissing) refuseMissingNlpService(model);
    const answered = await this.aiCallFailures.wrapAiCall({ ...feature, model }, async () => {
      refuseUnsendableMedia({ model, messages });
      const wire = judgeVerdictWireOf(model);
      const system = systemFor({ system: input.system, wire });
      const call: JudgeCall = {
        model: handle,
        ...judgePromptOf({
          model,
          system,
          messages,
          ...cacheOptionOf({ input, dialect, model }),
          reasoningEffort: input.reasoningEffort,
        }),
        abortSignal: ModelProviderJudgeStructuredService.abortSignalOf(input),
        ...(input.maxRetries === undefined ? {} : { maxRetries: input.maxRetries }),
        ...judgeTemperatureOptionOf({
          model,
          temperature: input.temperature,
          deterministic: input.deterministic,
        }),
      };
      const answer = await this.verdictOf({
        call,
        schema: input.schema,
        wire,
        model,
        projectId: input.projectId,
      });
      return { ...answer, hourWrites: hourCacheWritesOf(answer.usage?.raw) };
    });
    const { usage, costUsd } = pricedCallOf({
      model,
      answered,
      // The handle hands back only the rules that may price this call: none on a managed provider.
      projectRates: rules.readable ? resolved.projectRates : undefined,
    });
    // The model answered: a missing or invalid verdict is its answer, not a passing failure.
    const { verdict } = answered;
    if (verdict.kind !== "given") {
      throw this.noVerdictErrorOf({ feature, model, verdict, costUsd });
    }
    // The SDK parsed the verdict with the schema and types a generic one's as unknown.
    const object = verdict.object as z.infer<Schema>;
    return { object, model, usage, costUsd };
  }

  /** Two projects may give one name to different deployments, so each remembers its own. */
  private rememberTemperatureRefusal(key: string): void {
    this.temperatureRefusals.add(key);
    if (this.temperatureRefusals.size <= this.temperatureRefusalLimit) return;
    const [oldest] = this.temperatureRefusals;
    if (oldest !== undefined) this.temperatureRefusals.delete(oldest);
  }

  /** The error of an answer with no usable verdict, once its facts are in the log. */
  private noVerdictErrorOf({
    feature,
    model,
    verdict,
    costUsd,
  }: {
    feature: ReturnType<typeof findFeatureByKey>[number];
    model: string;
    verdict: Exclude<JudgeAnswer["verdict"], { kind: "given" }>;
    costUsd: number | null;
  }): AiCallFailedError {
    const reason =
      verdict.kind === "refused" ? judgeInvalidVerdictReasonOf(verdict.error) : verdict.reason;
    // The reason can quote the model's answer: the run shows it, the log keeps its facts.
    this.logger.warn(
      {
        featureKey: feature.key,
        model,
        verdict: verdict.kind,
        reasonLength: reason.length,
        ...(verdict.kind === "refused" ? { err: verdict.error } : {}),
      },
      "The judge gave no valid verdict",
    );
    return new AiCallFailedError({
      featureKey: feature.key,
      role: feature.role,
      featureDisplayName: feature.displayName,
      originalErrorMessage: reason.split("\n")[0]!.slice(0, 600),
      retryable: false,
      model,
      ...(costUsd === null ? {} : { costUsd }),
    });
  }

  /** The verdict, asked at temperature 1 once the model is known to take no other. */
  private async verdictOf(input: {
    call: JudgeCall;
    schema: z.ZodType;
    wire: JudgeVerdictWire;
    model: string;
    projectId: string;
  }): Promise<JudgeAnswer> {
    const answerTo = (call: JudgeCall) =>
      input.wire === "json_schema"
        ? verdictByJson({ call, schema: input.schema })
        : this.verdictByToolElseJson({ ...input, call });
    const { temperature } = input.call;
    const refusalKey = `${input.projectId}:${input.model}`;
    if (temperature !== undefined && this.temperatureRefusals.has(refusalKey)) {
      return answerTo({ ...input.call, temperature: 1 });
    }
    try {
      return await answerTo(input.call);
    } catch (error) {
      if (temperature === undefined || temperature === 1 || !isTemperatureRefused(error)) {
        throw error;
      }
      this.rememberTemperatureRefusal(refusalKey);
      // The error itself carries the request, so the trace's text, and stays out of the log.
      this.logger.info(
        { model: input.model },
        "The judge model takes only its default temperature; asking again with temperature 1",
      );
      return answerTo({ ...input.call, temperature: 1 });
    }
  }

  /** By the verdict tool, or as JSON when the provider refuses tools on a model that reasons. */
  private async verdictByToolElseJson({
    call,
    schema,
    wire,
    model,
  }: {
    call: JudgeCall;
    schema: z.ZodType;
    wire: JudgeVerdictWire;
    model: string;
  }): Promise<JudgeAnswer> {
    const isForced = wire === "forced_tool";
    try {
      return await verdictByTool({ call, schema, isForced });
    } catch (error) {
      // An asked tool's prompt names the tool, so only a forced one can be asked again as JSON.
      if (!isForced || !isToolRefusedForReasoning(error)) throw error;
      // The error itself carries the request, so the trace's text, and stays out of the log.
      this.logger.info(
        { model },
        "The judge model refuses tools while it reasons; asking for JSON",
      );
      return verdictByJson({ call, schema });
    }
  }
}
