/**
 * What the scenario judge is told beside the SDK's own rules when it decides, after a turn, whether
 * the run goes on. Only for a run whose decisions are shown the trace: the rule names tool results.
 * @see modules/scenario/specs/judge-preview.feature
 */

import type {
  LanguageModelV3CallOptions,
  LanguageModelV3Message,
  LanguageModelV3Prompt,
} from "@ai-sdk/provider";

/** The tool only a turn decision offers; a verdict never does. */
const TURN_DECISION_TOOL = "continue_test";

const SDK_RULES_END = "\n</rules>";

/** Without it, a tool's "not done yet" under an agent that sounds finished ended runs too early. */
export const TURN_DECISION_RULE =
  "Read the last tool results before you decide. If an action a criterion asks for has not succeeded yet, and the agent or the user could still complete it in a later turn, call continue_test, even when the agent sounds finished. If it has succeeded, or can no longer succeed, that criterion needs no more turns.";

function withRule(message: LanguageModelV3Message): LanguageModelV3Message {
  if (message.role !== "system") return message;
  const end = message.content.lastIndexOf(SDK_RULES_END);
  if (end === -1) return message;
  const content = `${message.content.slice(0, end)}\n- ${TURN_DECISION_RULE}${message.content.slice(end)}`;
  return { ...message, content };
}

/** The prompt of a judge's call, with the rule last among the SDK's when it is a turn decision. */
export function addTurnDecisionRule({
  prompt,
  tools,
}: Pick<LanguageModelV3CallOptions, "prompt" | "tools">): LanguageModelV3Prompt {
  const isTurnDecision = tools?.some(({ name }) => name === TURN_DECISION_TOOL) ?? false;
  return isTurnDecision ? prompt.map(withRule) : prompt;
}
