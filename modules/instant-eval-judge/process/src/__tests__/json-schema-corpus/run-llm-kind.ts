/**
 * An LLM kind sent the caller's schema as the one forced tool through the real HTTP channel, its
 * input read and checked.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJudgeLlmKind } from "@langwatch/instant-eval-judge-contract";
import type { MockAgent } from "undici";

import { checkAnswerInput } from "./answer-input-check.ts";
import { installReply, type LlmBadCase, MODEL, type UpstreamLog } from "./fake-upstreams.ts";
import { llmJudgeOnFake } from "./llm-judge-on-fake.ts";
import { TOOL } from "./run-constants.ts";
import type { RunOutcome } from "./run-outcome.ts";

interface LlmRunInput {
  readonly kind: InstantEvalJudgeLlmKind;
  readonly agent: MockAgent;
  readonly schema: unknown;
  /** The input a good model gives the tool, or the bad reply it gives instead. */
  readonly reply: { input: unknown } | { bad: LlmBadCase; input: unknown };
}

interface LlmRun {
  readonly outcome: RunOutcome;
  readonly log: UpstreamLog;
  /** The parameters the request offered the tool. */
  readonly sentParameters: unknown;
}

export async function runLlmKind({ kind, agent, schema, reply }: LlmRunInput): Promise<LlmRun> {
  const { channel, fake } = llmJudgeOnFake({ kind, agent });
  const fakeReply =
    "bad" in reply
      ? fake.bad({ tool: TOOL, input: reply.input, badCase: reply.bad })
      : fake.toolCall({ tool: TOOL, input: reply.input });
  const log = installReply({ agent, fake, reply: fakeReply });
  const answer = await channel.call({
    wire: kind,
    model: MODEL,
    system: "Answer in the shape of the tool.",
    user: "The reply under judgement.",
    tools: [
      {
        name: TOOL,
        description: "Give the answer.",
        parameters: schema as Record<string, unknown>,
      },
    ],
    forcedTool: TOOL,
    timeoutMs: 5_000,
  });
  const sentParameters = fake.sentParameters(log.bodies[0]);
  if (answer.outcome === "skipped") {
    return { outcome: { outcome: "failed", failure: "no_answer" }, log, sentParameters };
  }
  const checked = checkAnswerInput({ schema, input: answer.input });
  if (checked.outcome === "failed") {
    return { outcome: { outcome: "failed", failure: checked.failure }, log, sentParameters };
  }
  return { outcome: { outcome: "valid", json: checked.json }, log, sentParameters };
}
