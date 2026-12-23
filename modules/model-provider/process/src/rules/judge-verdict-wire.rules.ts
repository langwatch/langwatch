/** How a judge call gets its verdict back, by what the model that runs accepts (ADR-236). */
import { pickServedModelMetadata } from "@langwatch/model-provider-contract";

/**
 * `forced_tool`: the provider makes the model call the verdict tool. `asked_tool`: the model is
 * told to call it. `json_schema`: the answer itself is JSON of the verdict's schema, no tool.
 */
export type JudgeVerdictWire = "forced_tool" | "asked_tool" | "json_schema";

/** What a model that cannot be forced is told, after the judge's own system turn. */
export function askedToolInstruction(toolName: string): string {
  return `Answer only by calling the ${toolName} tool, exactly once. Write no other text.`;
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
 * OpenAI and Azure chat completions refuse tools on a model that reasons and cannot stop (GPT-6.1
 * Sol and later). A reasoning model the catalogue gives no effort values for reads as one.
 */
function refusesToolsWhileReasoning(model: string): boolean {
  if (!/^(?:openai|azure)\//.test(model)) return false;
  const metadata = pickServedModelMetadata(model);
  const parameters = metadata?.supportedParameters ?? [];
  if (!parameters.includes("reasoning_effort") || !parameters.includes("structured_outputs")) {
    return false;
  }
  const reasoning = metadata?.reasoningConfig;
  return !(reasoning?.canDisable && reasoning.allowedValues.includes("none"));
}
