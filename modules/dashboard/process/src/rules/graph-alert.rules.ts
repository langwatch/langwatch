import type { Trigger } from "@langwatch/automation-contract";
import type { GraphAlert } from "@langwatch/dashboard-contract";

/** What a stored graph alert keeps in `actionParams`, each field possibly absent. */
type StoredAlertParams = {
  members?: string[];
  slackIntegrationId?: string;
  slackChannelId?: string;
  seriesName?: string;
  threshold?: unknown;
  operator?: unknown;
  timePeriod?: unknown;
};

/**
 * The alert bell on a card header, or an incomplete outcome when the stored rule is. A trigger
 * linked to a graph without a threshold, operator and period (saved as a plain automation) has
 * no rule to show, so the card reads no alert instead of failing the whole response.
 */
export type GraphAlertReading = { kind: "complete"; alert: GraphAlert } | { kind: "incomplete" };

export function readGraphAlert(trigger: Trigger): GraphAlertReading {
  const parameters = trigger.actionParams as StoredAlertParams;
  const { threshold, operator, timePeriod } = parameters;
  if (
    typeof threshold !== "number" ||
    typeof operator !== "string" ||
    typeof timePeriod !== "number"
  ) {
    return { kind: "incomplete" };
  }

  const alert = {
    enabled: true as const,
    threshold,
    operator,
    timePeriod,
    seriesName: parameters.seriesName || "",
    type: trigger.alertType,
    action: trigger.action,
    actionParams: {
      members: parameters.members,
      slackIntegrationId: parameters.slackIntegrationId,
      slackChannelId: parameters.slackChannelId,
      seriesName: parameters.seriesName,
    },
    triggerId: trigger.id,
  };
  return { kind: "complete", alert };
}
