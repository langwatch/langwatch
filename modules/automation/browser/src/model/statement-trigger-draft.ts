/**
 * The statement editor's draft as pure values: the value rule a value statement fires by, the
 * advice to write a value alert when rows match too often, and the upsert a save sends.
 * Spec: modules/automation/specs/automations-page.feature
 */
import {
  parseValueAlertRule,
  VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES,
  VALUE_ALERT_DEFAULT_MIN_RESULTS,
  type NotificationCadence,
  type TriggerMatchPlan,
  type ValueAlertRule,
} from "@langwatch/automation-contract";

import { actionParamsOf, type DeliveryDraft } from "./delivery-draft.ts";

/** Rows matching more often than this a day read better as one value alert. */
export const VALUE_SHAPE_ADVICE_PER_DAY = 100;

/** The windows the When row offers, in minutes. */
export const VALUE_WINDOWS_MINUTES = [5, 15, 60, 360, 1440, 10_080] as const;

export const DEFAULT_VALUE_RULE: ValueAlertRule = {
  operator: "gt",
  threshold: 0,
  timePeriod: 60,
  minResults: VALUE_ALERT_DEFAULT_MIN_RESULTS,
  cooldownMinutes: VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES,
};

/** The rule a stored trigger holds, or the default for a new value alert. */
export function deriveValueRule(actionParams: unknown): ValueAlertRule {
  return parseValueAlertRule(actionParams) ?? DEFAULT_VALUE_RULE;
}

/** Whether to propose the value shape: a rows statement on traces matching often. */
export function shouldProposeValueShape({
  plan,
  matchesPerDay,
}: {
  plan: TriggerMatchPlan | undefined;
  matchesPerDay: number | undefined;
}): boolean {
  return (
    plan?.shape === "rows" &&
    matchesPerDay !== undefined &&
    matchesPerDay > VALUE_SHAPE_ADVICE_PER_DAY
  );
}

/** "about 1,200", the way the estimate line says a daily count. */
export function aboutWords(perDay: number): string {
  return Math.round(perDay).toLocaleString("en-GB");
}

/** What upsert takes for a statement trigger. */
export function buildStatementUpsert({
  projectId,
  triggerId,
  name,
  statement,
  monitorId,
  delivery,
  isValue,
  rule,
  cadence,
}: {
  projectId: string;
  triggerId: string | undefined;
  name: string;
  statement: string;
  monitorId: string | null | undefined;
  delivery: DeliveryDraft;
  isValue: boolean;
  rule: ValueAlertRule;
  cadence: NotificationCadence;
}) {
  return {
    projectId,
    ...(triggerId ? { triggerId } : {}),
    name: name.trim(),
    action: delivery.action,
    filters: {},
    query: statement.trim(),
    monitorId: monitorId ?? null,
    actionParams: actionParamsOf(delivery),
    templates: {},
    ...(isValue ? { valueAlert: rule } : { notificationCadence: cadence }),
  };
}
