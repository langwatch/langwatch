/**
 * One schema-shaped answer for a feature's own prompt, on any provider (ADR-236).
 * Spec: specs/model-provider-structured-generation.feature
 */
import type { ModelProviderStructuredGenerationInput } from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { asSchema, generateText, type LanguageModel, tool } from "ai";
import { z } from "zod";

import { reasoningOffOptionsOf } from "../rules/judge-structured.rules.ts";
import {
  jsonInText,
  refusalFactsOf,
  refusesForcedTool,
  systemWithSchemaOf,
} from "../rules/structured-answer.rules.ts";
import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";

const ANSWER_TOOL = "answer";

type StructuredCall = {
  handle: LanguageModel;
  model: string;
  input: ModelProviderStructuredGenerationInput;
  /** One deadline for the whole answer, the second attempt included. */
  abortSignal: AbortSignal;
};

/** The first attempt: the answer, or why JSON is asked for next. */
type ToolAttempt =
  | { kind: "answered"; answer: unknown }
  | { kind: "ignored" }
  | { kind: "refused"; error: unknown };

/** Providers want an object at a tool input's root, so a union schema travels as `answer`. */
function answerSchemaOf(schema: z.ZodType) {
  return z.object({ answer: schema });
}

async function answerByTool({
  handle,
  model,
  input,
  abortSignal,
}: StructuredCall): Promise<ToolAttempt> {
  const answerSchema = answerSchemaOf(input.schema);
  const result = await generateText({
    model: handle,
    system: input.system,
    prompt: input.prompt,
    tools: {
      [ANSWER_TOOL]: tool({ description: "Give the answer.", inputSchema: answerSchema }),
    },
    toolChoice: { type: "tool", toolName: ANSWER_TOOL },
    providerOptions: reasoningOffOptionsOf(model),
    maxRetries: input.maxRetries,
    abortSignal,
  });
  const call = result.toolCalls.find((candidate) => candidate.toolName === ANSWER_TOOL);

  // Only a finished reply counts as ignoring the tool: one cut short or filtered fails as it is.
  if (!call && result.finishReason === "stop") return { kind: "ignored" };
  return { kind: "answered", answer: answerSchema.parse(call?.input).answer };
}

/** Asked in words only: Claude is refused a JSON response format as well as a forced tool. */
async function answerByJson({ handle, input, abortSignal }: StructuredCall): Promise<unknown> {
  const answerSchema = answerSchemaOf(input.schema);
  const jsonSchema = await asSchema(answerSchema).jsonSchema;
  const result = await generateText({
    model: handle,
    system: systemWithSchemaOf({ system: input.system, jsonSchema }),
    prompt: input.prompt,
    maxRetries: 0,
    abortSignal,
  });

  return answerSchema.parse(jsonInText(result.text)).answer;
}

/** Executes feature-owned structured prompts without exposing a vendor model handle to peers. */
export class ModelProviderStructuredGenerationService {
  static create(input: {
    execution: Pick<ModelProviderExecutionHandleService, "resolveWithModel">;
    logger?: Logger;
  }): ModelProviderStructuredGenerationService {
    return new ModelProviderStructuredGenerationService(
      input.execution,
      input.logger ?? createLogger("langwatch:model-provider:structured-generation"),
    );
  }

  readonly #execution: Pick<ModelProviderExecutionHandleService, "resolveWithModel">;
  readonly #logger: Logger;

  private constructor(
    execution: Pick<ModelProviderExecutionHandleService, "resolveWithModel">,
    logger: Logger,
  ) {
    this.#execution = execution;
    this.#logger = logger;
  }

  /**
   * A forced tool call first: Anthropic on Bedrock refuses a JSON response format. A model that
   * refuses tools, or answers in prose instead of calling one, is asked once more for JSON.
   */
  async generate(input: ModelProviderStructuredGenerationInput): Promise<unknown> {
    const { handle, model } = await this.#execution.resolveWithModel({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });
    const call = { handle, model, input, abortSignal: AbortSignal.timeout(input.timeoutMs) };
    const first = await answerByTool(call).catch((error: unknown): ToolAttempt => {
      if (!refusesForcedTool(error)) throw error;
      return { kind: "refused", error };
    });
    if (first.kind === "answered") return first.answer;
    this.#logger.warn(
      {
        projectId: input.projectId,
        featureKey: input.featureKey,
        model,
        ...(first.kind === "refused" ? refusalFactsOf(first.error) : {}),
      },
      `the model ${first.kind} a forced tool call; asking for JSON`,
    );
    return answerByJson(call);
  }
}
