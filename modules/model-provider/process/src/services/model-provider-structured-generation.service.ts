import type { ModelProviderStructuredGenerationInput } from "@langwatch/model-provider-contract";
import { generateText, tool } from "ai";

import type { ModelProviderExecutionHandleService } from "./model-provider-execution-handle.service.ts";

const ANSWER_TOOL = "answer";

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
    const result = await generateText({
      model,
      system: input.system,
      prompt: input.prompt,
      tools: {
        [ANSWER_TOOL]: tool({ description: "Give the answer.", inputSchema: input.schema }),
      },
      toolChoice: { type: "tool", toolName: ANSWER_TOOL },
      maxRetries: input.maxRetries,
      abortSignal: AbortSignal.timeout(input.timeoutMs),
    });
    const answer = result.toolCalls.find((call) => call.toolName === ANSWER_TOOL);

    return input.schema.parse(answer?.input);
  }
}
