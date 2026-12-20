import { createHash } from "node:crypto";

import {
  buildGraphAlertTemplateContext,
  TRIGGER_VALUE_COLUMN,
  type Trigger,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";

import type { AutomationGraphNotifier } from "../../../channels/automation-graph-alert.channel.ts";
import type { ValueAlertIncidentRepository } from "../../../repositories/value-alert-incident.repository.ts";
import type {
  AutomationLogger,
  AutomationProjectDirectory,
} from "../../../services/automation.service.ts";
import type { AutomationDispatchError } from "../../graph-alert/services/automation-graph-activity.service.ts";
import type { SlackDestinationService } from "../../slack/services/slack-destination.service.ts";

/** How long a claim's send may stay pending before a later check or delivery takes it over. */
export const VALUE_ALERT_SEND_LEASE_MS = 2 * 60_000;

export type ValueAlertDeliveryDeps = Readonly<{
  incidents: Pick<
    ValueAlertIncidentRepository,
    "findLastResolvedId" | "claimOpen" | "reclaimStale" | "markSent" | "deleteOpenClaim"
  >;
  projects: AutomationProjectDirectory;
  notifier: AutomationGraphNotifier;
  slackDestinations: Pick<SlackDestinationService, "findSlackDestination">;
  dispatchErrors: AutomationDispatchError;
  logger: AutomationLogger;
  baseHost: string;
}>;

/** What one fire of a value or batch alert came to. */
export type ValueAlertFireOutcome = "fire" | "already_firing" | "not_breached" | "not_delivered";

export type ValueAlertFire = Readonly<{
  trigger: Trigger;
  groupKey: string;
  metricLabel: string;
  rule: Pick<ValueAlertRule, "operator" | "threshold">;
  /** The rolling window in minutes, or a batch window's own length. */
  timePeriodMinutes: number;
  value: number;
  window: { start: Instant; end: Instant };
  /** Names a fixed period, such as a batch's window, in place of the rolling one. */
  periodLabel?: string;
  now: Instant;
}>;

/**
 * Opens one group's incident and sends its alert, for a value alert's check and for a batch
 * alert's settled window alike (spec: trigger-query-value-alerts.feature, ADR-263).
 */
export class ValueAlertDeliveryService {
  static create(deps: ValueAlertDeliveryDeps): ValueAlertDeliveryService {
    return new ValueAlertDeliveryService(deps);
  }

  private constructor(private readonly deps: ValueAlertDeliveryDeps) {}

  async fire(fire: ValueAlertFire): Promise<ValueAlertFireOutcome> {
    const { trigger, groupKey } = fire;
    const request = { projectId: trigger.projectId, triggerId: trigger.id };
    const project = await this.deps.projects.findById(request.projectId);
    if (!project) return "not_breached";
    const destination = await this.slackDestination(trigger);
    // The fire follows the group's last resolved incident, so a retry of it keeps its digest.
    const previous = await this.deps.incidents.findLastResolvedId({ ...request, groupKey });
    const claim = await this.claim({ request, groupKey, now: fire.now });
    if (claim === "sent") return "already_firing";
    if (claim === "pending") return "not_delivered";
    const held = { id: claim.id, projectId: request.projectId, claimedAt: fire.now };
    let didSend: boolean;
    try {
      const sent = await this.deps.notifier.dispatch({
        trigger,
        project,
        context: this.context({ fire, project }),
        recipients: readRecipients(trigger.actionParams),
        slackWebhook: destination.slackWebhook,
        botDestination: destination.botDestination,
        fireDigest: createHash("sha256")
          .update(`${trigger.id}:value:${groupKey}:${previous ?? "genesis"}`)
          .digest("hex")
          .slice(0, 16),
      });
      didSend = sent.didSend;
    } catch (error) {
      return this.notDelivered({ request, held, error });
    }
    if (!didSend) return this.releaseUnsent({ request, held });
    try {
      await this.deps.incidents.markSent(held);
    } catch (error) {
      // Sent: the incident stays open, and a takeover after the lease finds the notifier's receipt.
      this.deps.logger.warn(
        { ...request, error: String(error) },
        "value alert was sent but its claim could not be marked sent",
      );
    }
    return "fire";
  }

  /** Nothing went out (no recipients left): the claim is freed, or left to its lease. */
  private async releaseUnsent({
    request,
    held,
  }: {
    request: { projectId: string; triggerId: string };
    held: { id: string; projectId: string; claimedAt: Instant };
  }): Promise<ValueAlertFireOutcome> {
    try {
      await this.deps.incidents.deleteOpenClaim(held);
      return "not_breached";
    } catch (error) {
      this.deps.logger.warn(
        { ...request, error: String(error) },
        "value alert sent nothing and its claim could not be freed",
      );
      return "not_delivered";
    }
  }

  /**
   * Opens the group's claim, or takes over one whose send stayed pending past the lease: a send
   * that failed and could not free its claim is tried again, by the next due check or delivery.
   */
  private async claim({
    request,
    groupKey,
    now,
  }: {
    request: { projectId: string; triggerId: string };
    groupKey: string;
    now: Instant;
  }): Promise<{ id: string } | "sent" | "pending"> {
    const claim = await this.deps.incidents.claimOpen({ ...request, groupKey, sendPendingAt: now });
    if (claim !== "already-claimed") return claim;
    return this.deps.incidents.reclaimStale({
      ...request,
      groupKey,
      staleBefore: now.subtract({ milliseconds: VALUE_ALERT_SEND_LEASE_MS }),
      now,
    });
  }

  /**
   * A failed notification is recorded as the fire's outcome instead of failing the caller, so it
   * is tried again later rather than on every tick. A retryable failure frees the claim for that
   * retry; a terminal one keeps the incident open and no longer pending.
   */
  private async notDelivered({
    request,
    held,
    error,
  }: {
    request: { projectId: string; triggerId: string };
    held: { id: string; projectId: string; claimedAt: Instant };
    error: unknown;
  }): Promise<ValueAlertFireOutcome> {
    const { projectId, triggerId } = request;
    try {
      if (this.deps.dispatchErrors.isTerminal(error)) {
        await this.deps.incidents.markSent(held);
      } else {
        await this.deps.incidents.deleteOpenClaim(held);
      }
    } catch (releaseError) {
      // The claim stays pending, so a check or delivery after the send lease takes it over.
      this.deps.logger.warn(
        { projectId, triggerId, error: String(releaseError) },
        "value alert claim could not be released; it is retried once its send lease ends",
      );
    }
    this.deps.logger.warn(
      { projectId, triggerId, error: error instanceof Error ? error.message : String(error) },
      "value alert notification failed; the next due check tries again",
    );
    return "not_delivered";
  }

  /** Where a Slack alert posts; one with nowhere to post dead-letters, as a graph alert does. */
  private async slackDestination(trigger: Trigger): Promise<{
    botDestination: { token: string; channel: string } | null;
    slackWebhook: string | null;
  }> {
    if (trigger.action !== "SEND_SLACK_MESSAGE") {
      const webhook = trigger.actionParams.slackWebhook;
      return { botDestination: null, slackWebhook: typeof webhook === "string" ? webhook : null };
    }
    const [destination] = await this.deps.slackDestinations.findSlackDestination({
      projectId: trigger.projectId,
      actionParams: trigger.actionParams,
    });
    if (destination?.kind === "webhook") {
      return { botDestination: null, slackWebhook: destination.url };
    }
    if (destination?.kind === "bot" && destination.channel) {
      return {
        botDestination: { token: destination.token, channel: destination.channel },
        slackWebhook: null,
      };
    }
    throw this.deps.dispatchErrors.createTerminal(
      `Slack delivery for alert "${trigger.name}" has no usable connection: it is missing its token or channel, so the alert cannot be delivered.`,
    );
  }

  private context({
    fire,
    project,
  }: {
    fire: ValueAlertFire;
    project: { id: string; name: string; slug: string };
  }) {
    const { trigger } = fire;
    return buildGraphAlertTemplateContext({
      trigger: { id: trigger.id, name: trigger.name, alertType: trigger.alertType },
      graph: { id: "", name: trigger.name, url: this.watchedUrl({ trigger, project }) },
      metric: { label: fire.metricLabel, seriesName: TRIGGER_VALUE_COLUMN },
      condition: {
        operator: fire.rule.operator,
        threshold: fire.rule.threshold,
        timePeriodMinutes: fire.timePeriodMinutes,
        ...(fire.periodLabel === undefined ? {} : { periodLabel: fire.periodLabel }),
      },
      currentValue: fire.value,
      window: fire.window,
      occurredAt: fire.now,
      reason: "scheduled-check",
      project,
      baseHost: this.deps.baseHost,
    });
  }

  /** The page the alert watches: its online evaluation, or the project's automations. */
  private watchedUrl({
    trigger,
    project,
  }: {
    trigger: Trigger;
    project: { slug: string };
  }): string {
    const projectUrl = `${this.deps.baseHost}/${project.slug}`;
    return trigger.monitorId
      ? `${projectUrl}/online-evaluations/${trigger.monitorId}`
      : `${projectUrl}/automations`;
  }
}

function readRecipients(actionParams: Record<string, unknown>): string[] {
  const members = actionParams.members;
  return Array.isArray(members) ? members.filter((m): m is string => typeof m === "string") : [];
}
