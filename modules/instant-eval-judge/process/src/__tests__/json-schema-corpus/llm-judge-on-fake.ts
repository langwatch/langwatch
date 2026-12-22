/**
 * The real LLM channel of one kind over a stand-in socket, with the fake that answers it.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJudgeLlmKind } from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import type { MockAgent } from "undici";

import { HttpInstantEvalLlmJudgeChannel } from "../../channels/http/http.instant-eval-llm-judge.channel.ts";
import { FAKE_GATEWAY, FAKE_UPSTREAMS, type LlmFake } from "./fake-upstreams.ts";

export function llmJudgeOnFake({
  kind,
  agent,
}: {
  kind: InstantEvalJudgeLlmKind;
  agent: MockAgent;
}): { channel: HttpInstantEvalLlmJudgeChannel; fake: LlmFake } {
  const fake = FAKE_UPSTREAMS[kind];
  if (fake.family !== "llm") throw new Error(`${kind} is not an LLM kind`);
  const channel = HttpInstantEvalLlmJudgeChannel.create({
    keys: { [kind]: "fake-key" },
    dispatcher: agent,
    logger: createTestLogger().logger,
    ...(kind === "openai_responses" ? {} : { gatewayBaseUrl: FAKE_GATEWAY }),
  });
  return { channel, fake };
}
