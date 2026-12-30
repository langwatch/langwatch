/**
 * The statement editor's draft as pure values: the value rule a value statement fires by, the
 * advice to write a value alert when rows match too often, and the upsert a save sends.
 * Spec: modules/automation/specs/automations-page.feature
 */
import {
  parseValueAlertRule,
  VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES,
  VALUE_ALERT_DEFAULT_MIN_RESULTS,
  type AlertType,
  type NotificationCadence,
  type TriggerMatchPlan,
  type TriggerTemplateDraft,
  type ValueAlertRule,
} from "@langwatch/automation-contract";

import { actionParamsOf, parseDeliveryDraft, type DeliveryDraft } from "./delivery-draft.ts";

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

/** A query an alert on a rate can start from: one number, over the alert's own window. */
export const VALUE_QUERY_EXAMPLE = [
  "SELECT countIf(ContainsErrorStatus) / count() AS value",
  "FROM traces",
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
].join("\n");

/** "about 1,200", the way the estimate line says a daily count. */
export function aboutWords(perDay: number): string {
  return Math.round(perDay).toLocaleString("en-GB");
}

/** Whether a stored trigger opens in the statement editor: a statement it has a control for. */
export function opensInStatementEditor(trigger: {
  query?: string | null | undefined;
  action: string;
  actionParams: Readonly<Record<string, unknown>>;
}): boolean {
  return !!trigger.query && parseDeliveryDraft(trigger) !== undefined;
}

/**
 * The drawer Edit opens: the statement editor for a statement it has controls for, read-only for
 * another statement, and the old editor for a trigger on filters or with the flag off.
 */
export function editDrawerOf({
  trigger,
  isStatementEditorOn,
}: {
  trigger: Parameters<typeof opensInStatementEditor>[0];
  isStatementEditorOn: boolean;
}): "statement" | "view" | "edit" {
  if (!isStatementEditorOn || !trigger.query) return "edit";
  return opensInStatementEditor(trigger) ? "statement" : "view";
}

/** A value statement cannot write rows: a dataset picked before it became one sends a message. */
export function effectiveDelivery({
  delivery,
  isValue,
  fallback,
}: {
  delivery: DeliveryDraft;
  isValue: boolean;
  fallback: DeliveryDraft;
}): DeliveryDraft {
  return isValue && delivery.action === "ADD_TO_DATASET" ? fallback : delivery;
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
  templates,
  alertType,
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
  /** The stored trigger's message templates, kept on an edit; none for a new trigger. */
  templates?: TriggerTemplateDraft | undefined;
  /** The stored severity, kept on an edit; none for a new trigger. */
  alertType?: AlertType | null | undefined;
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
    templates: templates ?? {},
    ...(alertType ? { alertType } : {}),
    ...(isValue ? { valueAlert: rule } : { notificationCadence: cadence }),
  };
}
