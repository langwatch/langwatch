/**
 * Which email a shutdown is due on a day, and what it names, over dates and plain facts.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import { modelsShutDownWithin } from "@langwatch/model-provider-contract";
import type { Notification } from "@langwatch/notification-contract";
import { Temporal } from "@langwatch/time";
import { z } from "zod";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days before the shutdown each email goes out. */
const FIRST_MAIL_DAYS = 14;
const REMINDER_DAYS = 3;

/** How far back an evaluator or a prompt counts as used. */
export const MODEL_USE_WINDOW_DAYS = 30;

export const MODEL_SHUTDOWN_NOTIFICATION_TYPE = "MODEL_SHUTDOWN";

export type ModelShutdownMailStage = "first" | "reminder";

/** The models that shut down on one day, and which of the two emails that day is due today. */
export type DueModelShutdown = Readonly<{
  date: string;
  stage: ModelShutdownMailStage;
  modelIds: readonly string[];
}>;

/** Every announced shutdown an email is due for on this day, the nearest first. */
export function findDueModelShutdowns({ today }: { today: string }): DueModelShutdown[] {
  const byDate = new Map<string, string[]>();
  for (const { modelId, date, isShutDown } of modelsShutDownWithin({
    days: FIRST_MAIL_DAYS,
    today,
  })) {
    if (!isShutDown) byDate.set(date, [...(byDate.get(date) ?? []), modelId]);
  }
  return [...byDate]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([date, modelIds]) => {
      const { days } = Temporal.PlainDate.from(today).until(date, { largestUnit: "day" });
      return { date, modelIds, stage: days <= REMINDER_DAYS ? "reminder" : "first" };
    });
}

/** The models whose announced day is this one, whether it is ahead or behind. */
export function findModelsShutDownOn({ date }: { date: string }): string[] {
  return modelsShutDownWithin({ days: 0, today: date })
    .filter((shutdown) => shutdown.date === date)
    .map(({ modelId }) => modelId);
}

const modelShutdownNotificationSchema = z.object({
  type: z.literal(MODEL_SHUTDOWN_NOTIFICATION_TYPE),
  shutdownDate: z.string(),
  stage: z.enum(["first", "reminder"]),
});
export type ModelShutdownNotification = z.infer<typeof modelShutdownNotificationSchema>;

/** The emails already recorded for this shutdown day. */
export function findSentStages({
  notifications,
  date,
}: {
  notifications: readonly Pick<Notification, "metadata">[];
  date: string;
}): ModelShutdownMailStage[] {
  return notifications.flatMap(({ metadata }) => {
    const { data } = modelShutdownNotificationSchema.safeParse(metadata);
    return data?.shutdownDate === date ? [data.stage] : [];
  });
}

/** Whether a day has passed since the last run, or none has run yet. */
export function isModelShutdownMailDue({
  at,
  lastRunAt,
}: {
  at: number;
  lastRunAt: number | null;
}): boolean {
  return lastRunAt === null || at - lastRunAt >= DAY_MS;
}

/** The model without its batch suffix, which is the same model at the provider. */
export function shutdownModelOf(modelId: string): string {
  return modelId.replace(/:batch$/, "");
}

/** Whether a trace's prompt names this one, by its id or handle, a version or a tag aside. */
export function isPromptUsed({
  prompt,
  usedIds,
}: {
  prompt: Readonly<{ promptId: string; name: string }>;
  usedIds: readonly string[];
}): boolean {
  return usedIds.some((used) => {
    const named = used.replace(/:[^:/]*$/, "");
    return [used, named].some((id) => id === prompt.promptId || id === prompt.name);
  });
}

export type ModelUseKind = "onlineEvaluations" | "workflows" | "prompts" | "evaluators";

/** The page that lists everything of a kind, under the project's address. */
export const MODEL_USE_LIST_PATHS: Readonly<Record<ModelUseKind, string>> = {
  onlineEvaluations: "/online-evaluations",
  workflows: "/workflows",
  prompts: "/prompts",
  evaluators: "/evaluators",
};

/** Where a person opens it, under the project's address. */
export function modelUsePath({
  kind,
  id,
  hasQuery = false,
}: {
  kind: ModelUseKind;
  id: string;
  /** An online evaluation with a query has a page of its own; the others open in the drawer. */
  hasQuery?: boolean;
}): string {
  const encoded = encodeURIComponent(id);
  switch (kind) {
    case "onlineEvaluations":
      return hasQuery
        ? `/online-evaluations/${encoded}`
        : `/online-evaluations?drawer.open=onlineEvaluation&drawer.monitorId=${encoded}`;
    case "workflows":
      return `/studio/${encoded}`;
    case "prompts":
      return `/prompts?promptId=${encoded}`;
    case "evaluators":
      return `/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=${encoded}`;
  }
}
