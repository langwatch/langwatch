/**
 * The direct call of an LLM kind: the question as the router asks it, read as a verdict.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  InstantEvalJudgeLlmKind,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { MockAgent } from "undici";

import { expectedVerdictOf } from "./decision-verdict.ts";
import { installReply, MODEL } from "./fake-upstreams.ts";
import type { FixtureDecision } from "./fixture-types.ts";
import { llmJudgeOnFake } from "./llm-judge-on-fake.ts";

export async function askLlmDirectly({
  kind,
  agent,
  decision,
  question,
}: {
  kind: InstantEvalJudgeLlmKind;
  agent: MockAgent;
  decision: FixtureDecision;
  question: InstantEvalQuestion;
}): Promise<boolean | string | undefined> {
  const { channel, fake } = llmJudgeOnFake({ kind, agent });
  const wanted = expectedVerdictOf({ decision });
  const input =
    typeof wanted === "boolean"
      ? { reasoning: "Because.", result: wanted }
      : { reasoning: "Because.", label: wanted };
  installReply({ agent, fake, reply: fake.toolCall({ tool: "evaluation", input }) });
  const answer = await channel.judge({
    wire: kind,
    model: MODEL,
    job: "llm_judge",
    question,
    text: "The reply under judgement.",
    timeoutMs: 5_000,
  });
  if (answer.outcome !== "answered") return undefined;
  if ("verdict" in answer) return answer.verdict;
  return "label" in answer ? answer.label : undefined;
}
