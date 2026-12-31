/** How a judge call gets its verdict back, by what the model that runs accepts (ADR-236). */
import { pickServedModelMetadata, servedModelIdOf } from "@langwatch/model-provider-contract";
import { APICallError, RetryError } from "ai";

/**
 * `forced_tool`: the provider makes the model call the verdict tool. `asked_tool`: the model is
 * told to call it. `json_schema`: the answer itself is JSON of the verdict's schema, no tool.
 */
export type JudgeVerdictWire = "forced_tool" | "asked_tool" | "json_schema";

/** What a model that cannot be forced is told, after the judge's own system turn. */
export function askedToolInstruction(toolName: string): string {
  return `Answer only by calling the ${toolName} tool, exactly once. Write no other text.`;
}

/** What a model that cannot be forced is told when it may look things up first. */
export function toolLoopInstruction(toolName: string): string {
  return `Call the other tools first when you need them. End by calling the ${toolName} tool, exactly once.`;
}

export function judgeVerdictWireOf(model: string): JudgeVerdictWire {
  if (refusesForcedTools(model)) return "asked_tool";
  return refusesToolsWhileReasoning(model) ? "json_schema" : "forced_tool";
}

/** The first release of each Claude line that answers 400 to a forced tool; Haiku 5.5 takes one. */
const FIRST_UNFORCEABLE: Readonly<Record<string, readonly [major: number, minor: number]>> = {
  opus: [5, 5],
  sonnet: [5, 5],
  fable: [5, 1],
  mythos: [5, 1],
  haiku: [5, 6],
};
const CLAUDE_ID = /claude-([a-z]+)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/;

function refusesForcedTools(model: string): boolean {
  const [, line = "", major, minor] = CLAUDE_ID.exec(model.toLowerCase()) ?? [];
  const first = FIRST_UNFORCEABLE[line];
  if (!first || major === undefined) return false;
  const [firstMajor, firstMinor] = first;
  if (Number(major) !== firstMajor) return Number(major) > firstMajor;
  return Number(minor ?? 0) >= firstMinor;
}

/**
 * Whether OpenAI's own chat completions answer the call: on OpenAI, on Azure, or behind a custom
 * endpoint whose model is named as OpenAI's. The gpt-oss models run on anyone's server.
 */
export function runsOnOpenAiChat(model: string): boolean {
  if (/^(?:openai|azure)\//.test(model)) return true;
  if (!model.startsWith("custom/")) return false;
  return /^openai\/(?!gpt-oss)/.test(servedModelIdOf(model));
}

/**
 * Whether the provider refused the verdict tool because the model reasons. The catalogue cannot
 * tell for a deployment or alias the customer named, so the refusal itself is read.
 */
export function isToolRefusedForReasoning(error: unknown): boolean {
  const refusal = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(refusal) || refusal.statusCode !== 400) return false;
  return /function tools/i.test(refusal.message) && /reasoning_effort/i.test(refusal.message);
}

/**
 * OpenAI and Azure chat completions refuse tools on a model that reasons and cannot stop (GPT-6.1
 * Sol and later). A reasoning model the catalogue gives no effort values for reads as one.
 */
function refusesToolsWhileReasoning(model: string): boolean {
  if (!runsOnOpenAiChat(model)) return false;
  const metadata = pickServedModelMetadata(model);
  const parameters = metadata?.supportedParameters ?? [];
  if (!parameters.includes("reasoning_effort") || !parameters.includes("structured_outputs")) {
    return false;
  }
  const reasoning = metadata?.reasoningConfig;
  return !(reasoning?.canDisable && reasoning.allowedValues.includes("none"));
}
