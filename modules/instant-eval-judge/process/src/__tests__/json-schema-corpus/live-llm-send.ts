/**
 * One live call to an LLM backend: the caller's schema as the forced tool, or the rule's question.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  InstantEvalJudgeLlmKind,
  InstantEvalJudgeRouteTable,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

import type { HttpInstantEvalLlmJudgeChannel } from "../../channels/http/http.instant-eval-llm-judge.channel.ts";
import { checkAnswerInput } from "./answer-input-check.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import { verdictOfJson } from "./json-verdict.ts";
import type { LiveCall, LiveSendResult } from "./live-call.ts";
import { liveOutputCapOf } from "./live-output-cap.ts";
import { INSTRUCTIONS, LIVE_TEXT, TOOL } from "./run-constants.ts";

export async function sendLiveToLlm({
  llm,
  call,
  fixture,
  question,
  config,
}: {
  llm: HttpInstantEvalLlmJudgeChannel;
  call: LiveCall & { kind: InstantEvalJudgeLlmKind };
  fixture: SchemaFixture;
  question: InstantEvalQuestion | undefined;
  config: InstantEvalJudgeRouteTable["backends"][string];
}): Promise<LiveSendResult> {
  const common = {
    wire: call.kind,
    model: config.model ?? "",
    timeoutMs: config.timeoutMs,
    maxOutputTokens: liveOutputCapOf(config),
    ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
  };
  if (call.role === "direct" && question) {
    const answer = await llm.judge({
      ...common,
      job: "llm_judge",
      question,
      text: LIVE_TEXT,
    });
    const usage = usageOf(answer);
    if (answer.outcome !== "answered") return { conforms: false, ...usage };
    const verdict = directVerdictOf(answer);
    return {
      conforms: verdict !== undefined,
      ...usage,
      ...(verdict === undefined ? {} : { verdict }),
    };
  }
  const answer = await llm.call({
    ...common,
    system: fixture.instructions ?? INSTRUCTIONS,
    user: LIVE_TEXT,
    tools: [
      {
        name: TOOL,
        description: "Give the answer.",
        parameters: fixture.schema as Record<string, unknown>,
      },
    ],
    forcedTool: TOOL,
  });
  const usage = usageOf(answer);
  if (answer.outcome !== "answered") return { conforms: false, ...usage };
  const checked = checkAnswerInput({ schema: fixture.schema, input: answer.input });
  if (checked.outcome !== "valid") return { conforms: false, ...usage };
  return { conforms: true, ...usage, ...verdictOf({ fixture, json: checked.json }) };
}

function directVerdictOf(answer: object): boolean | string | undefined {
  if ("verdict" in answer && typeof answer.verdict === "boolean") return answer.verdict;
  return "label" in answer && typeof answer.label === "string" ? answer.label : undefined;
}

function verdictOf({ fixture, json }: { fixture: SchemaFixture; json: unknown }): {
  verdict?: boolean | string;
} {
  if (fixture.expected.outcome !== "fits") return {};
  const value = verdictOfJson({ json, verdictField: fixture.expected.verdictField });
  return typeof value === "boolean" || typeof value === "string" ? { verdict: value } : {};
}

/**
 * A forced tool call always bills input and output, and the wire reader gives 0 for a count it
 * did not find, so a 0 here is a count that was not read.
 */
function usageOf({
  inputTokens,
  outputTokens,
}: {
  inputTokens: number;
  outputTokens: number;
}): Pick<LiveSendResult, "usage"> {
  return { usage: { inputTokens, ...(outputTokens > 0 ? { outputTokens } : {}) } };
}
