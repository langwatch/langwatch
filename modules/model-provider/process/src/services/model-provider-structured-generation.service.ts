/**
 * One schema-shaped answer for a feature's own prompt, on any provider (ADR-236).
 * Spec: specs/model-provider-structured-generation.feature
 */
import type { ModelProviderStructuredGenerationInput } from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { asSchema, generateObject, generateText, type LanguageModel, tool } from "ai";
import { z } from "zod";

import { askedToolInstruction, judgeVerdictWireOf } from "../rules/judge-verdict-wire.rules.ts";
import {
  jsonInText,
  refusalFactsOf,
  refusesJsonFormat,
  refusesTheTool,
  systemWithSchemaOf,
} from "../rules/structured-answer.rules.ts";
import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";

const ANSWER_TOOL = "answer";

type StructuredCall = {
  handle: LanguageModel;
  input: ModelProviderStructuredGenerationInput;
  /** One deadline for the whole answer, the second attempt included. */
  abortSignal: AbortSignal;
};

/** The tool attempt: the answer, or why JSON is asked for next. */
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
  input,
  abortSignal,
  isForced,
}: StructuredCall & { isForced: boolean }): Promise<ToolAttempt> {
  const answerSchema = answerSchemaOf(input.schema);
  const result = await generateText({
    model: handle,
    system: isForced ? input.system : `${input.system}\n\n${askedToolInstruction(ANSWER_TOOL)}`,
    prompt: input.prompt,
    tools: {
      [ANSWER_TOOL]: tool({ description: "Give the answer.", inputSchema: answerSchema }),
    },
    toolChoice: isForced ? { type: "tool", toolName: ANSWER_TOOL } : "auto",
    maxRetries: input.maxRetries,
    abortSignal,
  });
  const call = result.toolCalls.find((candidate) => candidate.toolName === ANSWER_TOOL);

  // Only a finished reply counts as ignoring the tool: one cut short or filtered fails as it is.
  if (!call && result.finishReason === "stop") return { kind: "ignored" };
  return { kind: "answered", answer: answerSchema.parse(call?.input).answer };
}

/** Asked in words only, for a model that takes neither a JSON response format nor the tool. */
async function answerInWords({ handle, input, abortSignal }: StructuredCall): Promise<unknown> {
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

  /** A JSON response format where the provider takes one, else the answer tool. */
  async generate(input: ModelProviderStructuredGenerationInput): Promise<unknown> {
    const { handle, model } = await this.#execution.resolveWithModel({
      projectId: input.projectId,
      featureKey: input.featureKey,
      sendsJsonSchema: false,
    });
    const abortSignal = AbortSignal.timeout(input.timeoutMs);
    if (refusesJsonFormat(model)) {
      return this.answerWithoutFormat({ handle, input, abortSignal, model });
    }

    const result = await generateObject({
      model: handle,
      schema: input.schema,
      system: input.system,
      prompt: input.prompt,
      maxRetries: input.maxRetries,
      abortSignal,
      experimental_repairText: ({ text }) =>
        Promise.resolve(JSON.stringify(jsonInText(text)) ?? null),
    });

    return input.schema.parse(result.object);
  }

  /** The tool first; a model that refuses it, or answers in prose, is asked once more in words. */
  private async answerWithoutFormat({
    model,
    ...call
  }: StructuredCall & { model: string }): Promise<unknown> {
    const isForced = judgeVerdictWireOf(model) !== "asked_tool";
    const first = await answerByTool({ ...call, isForced }).catch((error: unknown): ToolAttempt => {
      if (!refusesTheTool(error)) throw error;
      return { kind: "refused", error };
    });
    if (first.kind === "answered") return first.answer;
    this.#logger.warn(
      {
        projectId: call.input.projectId,
        featureKey: call.input.featureKey,
        model,
        ...(first.kind === "refused" ? refusalFactsOf(first.error) : {}),
      },
      `the model ${first.kind} the answer tool; asking for JSON`,
    );
    return answerInWords(call);
  }
}
