import {
  NOTIFICATION_CADENCES,
  TRIGGER_PLAN_REQUIRED_ACTIONS,
  TriggerNotFoundError,
  triggerMatchPlanSchema,
  triggerQueryMigrationSchema,
  triggerSchema,
  type Trigger,
  type TriggerAction,
  type TriggerMatchPlan,
  type TriggerPlanRequiredAction,
} from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:automation:trigger-mapper");

const parseCadence = (value: unknown): string =>
  typeof value === "string" && (NOTIFICATION_CADENCES as readonly string[]).includes(value)
    ? value
    : "immediate";

/**
 * An earlier release wrote `filters` and `actionParams` as JSON-encoded strings
 * inside the jsonb column. Unwrap those; anything that is not a plain object
 * after unwrapping reads as `{}` (with a warning) rather than failing the row.
 */
export function normaliseJsonObject(
  value: unknown,
  context: { column: string; triggerId?: unknown },
): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  let candidate: unknown = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      candidate = undefined;
    }
  }
  if (typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)) {
    return candidate as Record<string, unknown>;
  }
  logger.warn(
    { column: context.column, triggerId: context.triggerId, receivedType: typeof value },
    "trigger column is not a JSON object, reading it as an empty object",
  );
  return {};
}

/** A stored plan this release cannot read is no plan: the trigger then matches nothing by it. */
function parseMatchPlan(value: unknown, triggerId: unknown): TriggerMatchPlan | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = triggerMatchPlanSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  logger.warn({ triggerId }, "trigger match plan could not be read, reading no plan");
  return undefined;
}

/** The enum value an action outside the TriggerAction enum is stored as: an email with nobody. */
const STORED_ENUM_ACTION_FOR_KIND = "SEND_EMAIL" as const;
/**
 * Set on the email subject column of such a row: the previous release's follow-up block and
 * statement drawer keep a trigger with a custom template as stored instead of drawing an email.
 */
export const ACTION_KIND_TEMPLATE_MARKER = "Ask Langy to investigate";

export type StoredActionColumns = Readonly<{
  action: Exclude<TriggerAction, TriggerPlanRequiredAction>;
  actionKind: TriggerPlanRequiredAction | null;
  matchPlan: TriggerMatchPlan | null;
}>;

function isPlanRequiredAction(action: string): action is TriggerPlanRequiredAction {
  return (TRIGGER_PLAN_REQUIRED_ACTIONS as readonly string[]).includes(action);
}

/** How an action and its plan are stored: one outside the enum rides `actionKind` (ADR-264). */
export function toStoredActionColumns({
  action,
  matchPlan,
}: {
  action: TriggerAction;
  matchPlan: TriggerMatchPlan | null;
}): StoredActionColumns {
  if (!isPlanRequiredAction(action)) {
    const requires = matchPlan?.requires;
    if (matchPlan === null || requires === undefined)
      return { action, actionKind: null, matchPlan };
    const { requires: _dropped, ...plan } = matchPlan;
    return { action, actionKind: null, matchPlan: plan };
  }
  return {
    action: STORED_ENUM_ACTION_FOR_KIND,
    actionKind: action,
    matchPlan: matchPlan === null ? null : { ...matchPlan, requires: [action] },
  };
}

type RowAction = Readonly<{ known: true; action: string }> | Readonly<{ known: false }>;

/**
 * The action a row stands for. A plan written without `requires` means the previous release
 * rewrote the row since, so it reads as the enum value that release saved.
 */
function rowActionOf({
  value,
  plan,
}: {
  value: Record<string, unknown>;
  plan: TriggerMatchPlan | undefined;
}): RowAction {
  const kind = value.actionKind;
  if (kind === null || kind === undefined) return { known: true, action: String(value.action) };
  if (typeof kind !== "string" || !isPlanRequiredAction(kind)) return { known: false };
  const requires = plan?.requires ?? [];
  if (plan !== undefined && !requires.includes(kind)) {
    return { known: true, action: String(value.action) };
  }
  return { known: true, action: kind };
}

/** Whether this release knows the row's action; it logs the rows it leaves out. */
export function isReadableTriggerRow(row: unknown): boolean {
  const value = row as Record<string, unknown>;
  const plan = parseMatchPlan(value.matchPlan, value.id);
  if (rowActionOf({ value, plan }).known) return true;
  logger.warn(
    { triggerId: value.id, actionKind: value.actionKind },
    "trigger action kind is unknown to this release, leaving the row out",
  );
  return false;
}

/** Every row this release can read; one whose action kind it does not know is left out. */
export function mapTriggerRows(rows: readonly unknown[]): Trigger[] {
  return rows.filter((row) => isReadableTriggerRow(row)).map((row) => mapTriggerRow(row));
}

/** One row; a row whose action kind this release does not know reads as not found. */
export function mapTriggerRow(row: unknown): Trigger {
  const value = row as Record<string, unknown>;
  const plan = parseMatchPlan(value.matchPlan, value.id);
  const action = rowActionOf({ value, plan });
  if (!action.known) throw new TriggerNotFoundError();
  return mapKnownRow({ value, plan, action: action.action });
}

function mapKnownRow({
  value,
  plan,
  action,
}: {
  value: Record<string, unknown>;
  plan: TriggerMatchPlan | undefined;
  action: string;
}): Trigger {
  const isKind = isPlanRequiredAction(action);
  return triggerSchema.parse({
    ...value,
    action,
    actionParams: normaliseJsonObject(value.actionParams, {
      column: "actionParams",
      triggerId: value.id,
    }),
    filters: normaliseJsonObject(value.filters, { column: "filters", triggerId: value.id }),
    filterQuery: value.filterQuery ?? null,
    query: value.query ?? null,
    monitorId: value.monitorId ?? null,
    matchPlan: plan ?? null,
    queryMigration: triggerQueryMigrationSchema.safeParse(value.queryMigration).data ?? null,
    pausedReason: value.pausedReason ?? null,
    pausedAt: value.pausedAt ?? null,
    message: value.message ?? null,
    alertType: value.alertType ?? null,
    customGraphId: value.customGraphId ?? null,
    notificationCadence: parseCadence(value.notificationCadence),
    lastRunAt:
      typeof value.lastRunAt === "number" ? new Date(value.lastRunAt) : (value.lastRunAt ?? null),
    templates: isKind
      ? NO_TEMPLATES
      : {
          slackTemplateType: value.slackTemplateType ?? null,
          slackTemplate: value.slackTemplate ?? null,
          emailSubjectTemplate: value.emailSubjectTemplate ?? null,
          emailBodyTemplate: value.emailBodyTemplate ?? null,
        },
  });
}

const NO_TEMPLATES = {
  slackTemplateType: null,
  slackTemplate: null,
  emailSubjectTemplate: null,
  emailBodyTemplate: null,
};
