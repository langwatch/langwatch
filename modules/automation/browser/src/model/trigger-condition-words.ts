/**
 * What a trigger is about and when it fires, in the words the Automations list shows: the subject
 * chip (Traces, the evaluation's name, Custom) and the condition ("every fail, grouped every 15
 * min", "pass rate under 90% over 1 hour"). Spec: modules/automation/specs/automations-page.feature
 */
import type { TriggerMatchPlan } from "@langwatch/automation-contract";
import {
  APPLICATION_TRAFFIC_WORDS,
  isApplicationTrafficCondition,
} from "@langwatch/evaluator-contract";

import {
  parseFail,
  parseFollowUpMonitorId,
  parseFollowUpWhen,
  printDatasetStatement,
  type FollowUpWhen,
} from "./follow-up-statement.ts";

/** The fields of a stored trigger the words read. */
export type TriggerWordsInput = Readonly<{
  query?: string | null | undefined;
  matchPlan?: TriggerMatchPlan | null | undefined;
  monitorId?: string | null | undefined;
  customGraphId: string | null;
  actionParams: Readonly<Record<string, unknown>>;
  notificationCadence: string;
}>;

const CADENCE_WORDS: Readonly<Record<string, string>> = {
  "5min_digest": "grouped every 5 min",
  "15min_digest": "grouped every 15 min",
  hourly_digest: "grouped every hour",
};

const OPERATOR_WORDS: Readonly<Record<string, string>> = {
  lt: "under",
  lte: "at or under",
  gt: "above",
  gte: "at or above",
  eq: "at",
};

/** A window in minutes as people say it: "15 min", "1 hour", "6 hours", "1 day". */
export function windowWords(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "1 day" : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return `${minutes} min`;
}

function withCadence(words: string, cadence: string): string {
  const grouped = CADENCE_WORDS[cadence];
  return grouped ? `${words}, ${grouped}` : words;
}

/** "value under 0.9 over 1 hour", from a stored threshold rule; undefined without one. */
function ruleWords({
  noun,
  params,
}: {
  noun: string;
  params: Readonly<Record<string, unknown>>;
}): string | undefined {
  const { operator, threshold, timePeriod } = params;
  if (typeof operator !== "string" || typeof threshold !== "number") return undefined;
  const over = typeof timePeriod === "number" ? ` over ${windowWords(timePeriod)}` : "";
  return `${noun} ${OPERATOR_WORDS[operator] ?? operator} ${threshold}${over}`;
}

/** A batch alert's condition: "a batch's pass rate under 90%". */
function batchWords(when: Extract<FollowUpWhen, { kind: "batch" }>): string {
  switch (when.metric) {
    case "pass_rate":
      return `a batch's pass rate under ${when.threshold}%`;
    case "average_score":
      return `a batch's average score under ${when.threshold}`;
    case "judged":
      return `a batch judges fewer than ${when.threshold}`;
    case "stopped":
      return "a batch stops early (capped, limited or failed)";
  }
}

/** "every fail", or "every score under 3" where a line on the score says what a fail is. */
function failWords({ failLine }: { failLine?: number }): string {
  return failLine === undefined ? "every fail" : `every score under ${failLine}`;
}

/** What the block's When controls say: "every fail, grouped every 15 min" or the rate line. */
export function followUpWhenWords(when: FollowUpWhen): string {
  if (when.kind === "batch") return batchWords(when);
  if (when.kind === "score") {
    return `average score under ${when.threshold} over ${windowWords(when.windowMinutes)}`;
  }
  return when.kind === "every_fail"
    ? withCadence(failWords(when), when.cadence)
    : `pass rate under ${when.thresholdPercent}% over ${windowWords(when.windowMinutes)}`;
}

const CONDITIONS_SHOWN = 2;

const isApplicationTraffic = ({ text }: { text: string }) =>
  isApplicationTrafficCondition({ condition: text });

/**
 * " where A and B", from the conditions the author wrote; the compiler's guard is left out, and
 * the live application's traffic reads as the evaluation editor says it.
 */
function whereWords(plan: TriggerMatchPlan): string {
  const authored = plan.conditions.filter((condition) => !condition.added);
  const written = authored.filter((condition) => !isApplicationTraffic(condition));
  const traffic = authored.some(isApplicationTraffic) ? ` ${APPLICATION_TRAFFIC_WORDS}` : "";
  if (written.length === 0) return traffic;
  const shown = written.slice(0, CONDITIONS_SHOWN).map((condition) => condition.text);
  const more = written.length - shown.length;
  return `${traffic}${traffic && ","} where ${shown.join(" and ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The condition of a trigger written as a statement. */
function queryConditionWords(trigger: TriggerWordsInput & { query: string }): string {
  const monitorId = parseFollowUpMonitorId(trigger.query);
  const when = monitorId ? parseFollowUpWhen({ trigger, monitorId }) : undefined;
  if (when) return followUpWhenWords(when);
  const toDataset =
    trigger.monitorId &&
    parseFail({ ...trigger, monitorId: trigger.monitorId, print: printDatasetStatement });
  if (toDataset) return withCadence(failWords(toDataset), trigger.notificationCadence);
  const plan = trigger.matchPlan;
  if (!plan) return "custom query";
  if (plan.shape === "value") {
    if ((plan.value?.groupBy.length ?? 0) > 0) return "custom query";
    return ruleWords({ noun: "value", params: trigger.actionParams }) ?? "custom query";
  }
  const noun = plan.subject === "evaluations" ? "every matching result" : "every matching trace";
  return withCadence(`${noun}${whereWords(plan)}`, trigger.notificationCadence);
}

/** A value alert's own rule, grouped or not; undefined for batch alerts and anything else. */
export function describeValueAlertRule(trigger: TriggerWordsInput): string | undefined {
  const plan = trigger.matchPlan;
  if (!trigger.query || plan?.shape !== "value") return undefined;
  if (trigger.actionParams.batch !== undefined) return undefined;
  const grouped = (plan.value?.groupBy.length ?? 0) > 0;
  return ruleWords({ noun: grouped ? "any group's value" : "value", params: trigger.actionParams });
}

/** When a trigger fires, in plain words. */
export function describeTriggerCondition(trigger: TriggerWordsInput): string {
  if (trigger.query) return queryConditionWords({ ...trigger, query: trigger.query });
  if (trigger.customGraphId) {
    return ruleWords({ noun: "graph value", params: trigger.actionParams }) ?? "graph alert";
  }
  return withCadence("every matching trace", trigger.notificationCadence);
}

/** What a trigger is about, as the list's filter and chip group it. */
export type TriggerSubject =
  | Readonly<{ kind: "traces" }>
  | Readonly<{ kind: "evaluation"; monitorId: string; isBatch?: boolean }>
  | Readonly<{ kind: "custom" }>;

export function classifyTriggerSubject(trigger: TriggerWordsInput): TriggerSubject {
  if (trigger.monitorId) {
    const isBatch = trigger.actionParams.batch !== undefined;
    return { kind: "evaluation", monitorId: trigger.monitorId, ...(isBatch ? { isBatch } : {}) };
  }
  if (trigger.customGraphId) return { kind: "custom" };
  if (!trigger.query) return { kind: "traces" };
  if (trigger.matchPlan?.subject === "traces" && trigger.matchPlan.shape === "rows") {
    return { kind: "traces" };
  }
  return { kind: "custom" };
}

/** The chip's words; an evaluation no longer listed keeps a generic name. */
export function subjectLabel({
  subject,
  monitorNames,
}: {
  subject: TriggerSubject;
  monitorNames: ReadonlyMap<string, string>;
}): string {
  if (subject.kind === "traces") return "Traces";
  if (subject.kind === "custom") return "Custom";
  const name = monitorNames.get(subject.monitorId) ?? "Online evaluation";
  return subject.isBatch ? `${name} batches` : name;
}

/** The key one subject filters by: "traces", "custom", the monitor id, or its batches. */
export function subjectKey(subject: TriggerSubject): string {
  if (subject.kind !== "evaluation") return subject.kind;
  return subject.isBatch ? `${subject.monitorId}:batches` : subject.monitorId;
}
