/** What a condition's popover holds until Done: its words and, for one on the end, the end rule. */
import {
  type ConditionScope,
  type ConditionWords,
  customConditionWords,
  DEFAULT_END_RULE,
  type EndRuleDraft,
  isFieldInScope,
  type QueryCondition,
} from "@langwatch/monitor-contract/draft";

export type ConditionDraft = Readonly<{ words: ConditionWords; endRule: EndRuleDraft }>;

/** Moves the evaluation to each ended conversation, ended as the rule says. */
export type EndsConversation = (endRule: EndRuleDraft) => void;

/** A trace says by itself only that the agent marked its conversation ended. */
const MARKED_ENDED: EndRuleDraft = { ...DEFAULT_END_RULE, isQuietOn: false };

/** What the popover opens on: the condition it edits, or an empty one of its scope. */
export function conditionDraftOf({
  condition,
  words,
  scope,
}: {
  condition: QueryCondition | undefined;
  words: ConditionWords | undefined;
  scope: ConditionScope;
}): ConditionDraft {
  const saved = words ?? (condition && customConditionWords(condition));
  const field = scope === "conversation" ? "conversation_metadata" : "metadata";
  return {
    words: saved ?? { field, op: "=", value: "", key: "" },
    endRule: MARKED_ENDED,
  };
}

/** The draft left when the popover was closed, while its level still offers that field. */
export function keptConditionDraftOf({
  kept,
  scope,
}: {
  kept: ConditionDraft | undefined;
  scope: ConditionScope;
}): ConditionDraft | undefined {
  return kept && isFieldInScope({ key: kept.words.field, scope }) ? kept : undefined;
}
