/**
 * Test-only entry point for other modules: the real structured judge call (ADR-236) over a
 * stand-in model that answers the verdict tool, so a caller proves its schema and deadline
 * survive the SDK path.
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MockLanguageModelV3 } from "ai/test";

import { AiCallFailureService } from "../services/ai-call-failure.service.ts";
import { ModelProviderJudgeStructuredService } from "../services/model-provider-judge-structured.service.ts";

/** What one call put on the wire: the tools as JSON, and whether it carried a deadline. */
export type JudgeStructuredWireCall = { tools: string; hasDeadline: boolean };

/**
 * `judgeStructured` as the module runs it, with the model answering the verdict tool with
 * `toolArguments`, and the calls the model received.
 */
export function judgeStructuredAnswering({
  model,
  toolArguments,
}: {
  model: string;
  toolArguments: Record<string, unknown>;
}): {
  models: Pick<ModelProviderApi, "judgeStructured">;
  wireCalls: () => JudgeStructuredWireCall[];
} {
  const handle = new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [
        {
          type: "tool-call",
          toolCallId: "call_1",
          toolName: "submit_verdict",
          input: JSON.stringify(toolArguments),
        },
      ],
      finishReason: { unified: "tool-calls", raw: "tool_calls" },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 10, text: 10, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  const service = ModelProviderJudgeStructuredService.create({
    execution: {
      resolveWithModel: async (input) => ({ handle, model: input.model ?? model }),
    },
    aiCallFailures: AiCallFailureService.create(),
    costRules: { listCosts: async () => [] },
  });
  return {
    models: { judgeStructured: (input) => service.judge(input) },
    wireCalls: () =>
      handle.doGenerateCalls.map((call) => ({
        tools: JSON.stringify(call.tools ?? []),
        hasDeadline: call.abortSignal instanceof AbortSignal,
      })),
  };
}
