/**
 * One schema-shaped answer for a feature's own prompt, on any provider (ADR-236).
 * Spec: specs/model-provider-structured-generation.feature
 */
import type { ModelProviderStructuredGenerationInput } from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { asSchema, generateObject, generateText, type LanguageModel, tool } from "ai";
import { z } from "zod";

import { reasoningOffOptionsOf } from "../rules/judge-structured.rules.ts";
import { refusesForcedTool, systemWithSchemaOf } from "../rules/structured-answer.rules.ts";
import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";

const ANSWER_TOOL = "answer";

type StructuredCall = {
  handle: LanguageModel;
  model: string;
  input: ModelProviderStructuredGenerationInput;
  /** One deadline for the whole answer, the second attempt included. */
  abortSignal: AbortSignal;
};

/** Providers want an object at a tool input's root, so a union schema travels as `answer`. */
function answerSchemaOf(schema: z.ZodType) {
  return z.object({ answer: schema });
}

async function answerByTool({ handle, model, input, abortSignal }: StructuredCall) {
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

  return answerSchema.parse(call?.input).answer;
}

async function answerByJson({ handle, input, abortSignal }: StructuredCall): Promise<unknown> {
  const jsonSchema = await asSchema(input.schema).jsonSchema;
  const result = await generateObject({
    model: handle,
    output: "no-schema",
    system: systemWithSchemaOf({ system: input.system, jsonSchema }),
    prompt: input.prompt,
    maxRetries: 0,
    abortSignal,
  });

  return input.schema.parse(result.object);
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
   * refuses tools is asked once more for JSON.
   */
  async generate(input: ModelProviderStructuredGenerationInput): Promise<unknown> {
    const { handle, model } = await this.#execution.resolveWithModel({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });
    const call = { handle, model, input, abortSignal: AbortSignal.timeout(input.timeoutMs) };
    try {
      return await answerByTool(call);
    } catch (error) {
      if (!refusesForcedTool(error)) throw error;
      this.#logger.warn(
        { projectId: input.projectId, featureKey: input.featureKey, model, error },
        "the model refused a forced tool call; asking for JSON",
      );
      return answerByJson(call);
    }
  }
}
