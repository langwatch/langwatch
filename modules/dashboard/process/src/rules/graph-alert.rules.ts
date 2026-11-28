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
 * The alert bell on a card header, or `undefined` when the stored rule is incomplete. A trigger
 * linked to a graph without a threshold, operator and period (saved as a plain automation) has
 * no rule to show, so the card reads no alert instead of failing the whole response.
 */
export function graphAlertOf(trigger: Trigger): GraphAlert | undefined {
  const parameters = trigger.actionParams as StoredAlertParams;
  const { threshold, operator, timePeriod } = parameters;
  if (
    typeof threshold !== "number" ||
    typeof operator !== "string" ||
    typeof timePeriod !== "number"
  ) {
    return undefined;
  }

  return {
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
}
