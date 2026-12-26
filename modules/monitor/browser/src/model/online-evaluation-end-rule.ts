/**
 * When a conversation-level evaluation counts a conversation as ended, as the level settings edit
 * it: the reserved attribute, an "Also ends when" condition over traces, quiet minutes. ADR-260.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import {
  MONITOR_DEFAULT_END_RULE,
  MONITOR_DEFAULT_QUIET_MINUTES,
  monitorEndRuleSchema,
  type MonitorEndRule,
} from "@langwatch/monitor-contract";

/** The end rule as the controls hold it; the minutes stay as typed until saved. */
export type EndRuleDraft = Readonly<{
  onEndedAttribute: boolean;
  /** One LangWatchQL condition over `traces`, or null for none. */
  alsoEndsWhen: string | null;
  isQuietOn: boolean;
  quietMinutes: string;
}>;

/** The most quiet minutes the contract takes: one week. */
const MAX_QUIET_MINUTES = 10_080;

/** A new conversation-level evaluation ends on the reserved attribute or after 30 quiet minutes. */
export const DEFAULT_END_RULE: EndRuleDraft = {
  onEndedAttribute: MONITOR_DEFAULT_END_RULE.onEndedAttribute,
  alsoEndsWhen: MONITOR_DEFAULT_END_RULE.alsoEndsWhen,
  isQuietOn: true,
  quietMinutes: String(MONITOR_DEFAULT_QUIET_MINUTES),
};

/** A stored end rule read into the controls; a missing or unreadable one reads as the default. */
export function endRuleDraftOf(stored: unknown): EndRuleDraft {
  const parsed = monitorEndRuleSchema.safeParse(stored);
  if (!parsed.success) return DEFAULT_END_RULE;
  const rule = parsed.data;
  return {
    onEndedAttribute: rule.onEndedAttribute,
    alsoEndsWhen: rule.alsoEndsWhen,
    isQuietOn: rule.quietMinutes !== null,
    quietMinutes: String(rule.quietMinutes ?? MONITOR_DEFAULT_QUIET_MINUTES),
  };
}

/** What stops the end rule from being saved, on the control it is about. */
export type EndRuleIssues = Readonly<{
  /** No way for a conversation to end is set. */
  rule?: string | undefined;
  quietMinutes?: string | undefined;
  alsoEndsWhen?: string | undefined;
}>;

function parseQuietMinutes(draft: EndRuleDraft): number | undefined {
  const text = draft.quietMinutes.trim();
  if (!/^\d+$/.test(text)) return undefined;
  const minutes = Number(text);
  return minutes >= 1 && minutes <= MAX_QUIET_MINUTES ? minutes : undefined;
}

/** The issues the draft has on its own, before the server reads its condition. */
export function endRuleIssuesOf(draft: EndRuleDraft): EndRuleIssues {
  const neverEnds = !draft.onEndedAttribute && draft.alsoEndsWhen === null && !draft.isQuietOn;
  return {
    rule: neverEnds ? "Pick at least one way for a conversation to end." : undefined,
    quietMinutes:
      draft.isQuietOn && parseQuietMinutes(draft) === undefined
        ? "Write whole minutes, from 1 to 10,080 (one week)."
        : undefined,
  };
}

export function hasEndRuleIssues(issues: EndRuleIssues): boolean {
  return Boolean(issues.rule || issues.quietMinutes || issues.alsoEndsWhen);
}

/** The end rule a save sends; quiet minutes that cannot be read are left out. */
export function endRuleOf(draft: EndRuleDraft): MonitorEndRule {
  return {
    onEndedAttribute: draft.onEndedAttribute,
    alsoEndsWhen: draft.alsoEndsWhen?.trim() ? draft.alsoEndsWhen.trim() : null,
    quietMinutes: draft.isQuietOn ? (parseQuietMinutes(draft) ?? null) : null,
  };
}

/**
 * Which control a server issue on the end rule belongs to: a rule that never ends is about the
 * whole rule, anything else about the one condition the server reads.
 */
export function endRuleIssueOf(issue: Readonly<{ code: string; message: string }>): EndRuleIssues {
  return issue.code === "end_rule_never_ends"
    ? { rule: issue.message }
    : { alsoEndsWhen: issue.message };
}
