import type { ModelProviderStructuredGenerationInput } from "@langwatch/model-provider-contract";
import { generateText, tool } from "ai";
import { z } from "zod";

import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";

const ANSWER_TOOL = "answer";

/** Providers want an object at a tool input's root, so a union schema travels as `answer`. */
function answerSchemaOf(schema: z.ZodType) {
  return z.object({ answer: schema });
}

/** Executes feature-owned structured prompts without exposing a vendor model handle to peers. */
export class ModelProviderStructuredGenerationService {
  static create(input: {
    execution: ModelProviderExecutionHandleService;
  }): ModelProviderStructuredGenerationService {
    return new ModelProviderStructuredGenerationService(input.execution);
  }

  readonly #execution: ModelProviderExecutionHandleService;

  private constructor(execution: ModelProviderExecutionHandleService) {
    this.#execution = execution;
  }

  async generate(input: ModelProviderStructuredGenerationInput): Promise<unknown> {
    const model = await this.#execution.resolve({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });
    // A forced tool call carries the schema on every provider; a JSON response format is
    // refused on lanes without structured outputs (Anthropic on Bedrock), see ADR-236.
    const answerSchema = answerSchemaOf(input.schema);
    const result = await generateText({
      model,
      system: input.system,
      prompt: input.prompt,
      tools: {
        [ANSWER_TOOL]: tool({ description: "Give the answer.", inputSchema: answerSchema }),
      },
      toolChoice: { type: "tool", toolName: ANSWER_TOOL },
      maxRetries: input.maxRetries,
      abortSignal: AbortSignal.timeout(input.timeoutMs),
    });
    const call = result.toolCalls.find((candidate) => candidate.toolName === ANSWER_TOOL);

    return answerSchema.parse(call?.input).answer;
  }
}
