import {
  queryRefusedPauseReason,
  withheldWordsOf,
  type QueryRefusedPauseReason,
  type Trigger,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { Temporal, toDate, type Instant } from "@langwatch/time";

import type { AutomationQueryRefusalNotice } from "../../../channels/automation-query-refusal-notice.channel.ts";
import type { AutomationContainmentClaimRepository } from "../../../repositories/automation-containment-claim.repository.ts";
import type { AutomationRunawayRepository } from "../../../repositories/automation-runaway.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import { TRIGGER_MICROBATCH_TICK_MS } from "../../../rules/automation-microbatch.rules.ts";
import { triggerQueryDigest } from "../../../rules/trigger-settlement.rules.ts";
import type { AutomationRunawaySignals } from "../../runaway/services/runaway-containment.service.ts";
import type { AutomationSlackConnectionService } from "../../slack/services/automation-slack-connection.service.ts";

/** Refusals nearer each other than this are one tick's. */
const NEXT_TICK_AFTER_MS = TRIGGER_MICROBATCH_TICK_MS / 2;
const FIRST_REFUSAL_TTL_SECONDS = 3_600;

type RefusedTrigger = Pick<TriggerSummary, "id"> & Readonly<{ query: string }>;

type RefusalNotices = Pick<
  AutomationRunawayRepository,
  "notificationRecipients" | "projectName" | "automationUrl"
> &
  AutomationQueryRefusalNotice &
  Pick<AutomationRunawaySignals, "onAutoPaused" | "error" | "warn" | "info">;

type AutomationQueryRefusalDeps = Readonly<{
  claims: AutomationContainmentClaimRepository;
  notices: RefusalNotices;
  triggers: Pick<TriggerRepository, "findById" | "update">;
  slackConnections: Pick<AutomationSlackConnectionService, "updateConnectionClaim">;
  clock: AutomationClock;
}>;

/** What a refusal leads to: checked again later, or the automation no longer runs. */
export type AutomationQueryRefusalOutcome = "waiting" | "stopped";

/**
 * Pauses an automation whose query the privacy settings refuse on two ticks in a row, and mails
 * why and since when. Spec: trigger-query-microbatch.feature.
 */
export class AutomationQueryRefusalService {
  static create(deps: AutomationQueryRefusalDeps): AutomationQueryRefusalService {
    return new AutomationQueryRefusalService(deps);
  }

  private constructor(private readonly deps: AutomationQueryRefusalDeps) {}

  /** `at`: when the refused run started, so the passes of one run count as one tick. */
  async record(input: {
    projectId: string;
    trigger: RefusedTrigger;
    gates: readonly string[];
    at?: number;
  }): Promise<AutomationQueryRefusalOutcome> {
    const { projectId, trigger, gates } = input;
    try {
      const at = input.at ?? this.deps.clock.now().epochMilliseconds;
      const key = firstRefusalKey(trigger);
      const firstAt = await this.deps.claims.keepFirstTime({
        key,
        at,
        ttlSeconds: FIRST_REFUSAL_TTL_SECONDS,
      });
      if (at - firstAt < NEXT_TICK_AFTER_MS) return "waiting";

      const stored = await this.deps.triggers.findById({ projectId, triggerId: trigger.id });
      await this.deps.claims.forgetFirstTime(key);
      if (!stored?.active || stored.deleted) return "stopped";
      // Edited since this run read it: the new query has not been refused.
      if (stored.query !== trigger.query) return "waiting";
      await this.pause({ projectId, stored, reason: queryRefusedPauseReason(gates), firstAt });
      return "stopped";
    } catch (error) {
      this.deps.notices.error(
        { projectId, triggerId: trigger.id, error: messageOf(error) },
        "An automation whose query the privacy settings refuse could not be paused",
      );
      return "waiting";
    }
  }

  /** The query ran, so an earlier refusal is not the first of two in a row. */
  clear({ trigger }: { trigger: RefusedTrigger }): Promise<void> {
    return this.deps.claims.forgetFirstTime(firstRefusalKey(trigger));
  }

  private async pause(input: {
    projectId: string;
    stored: Trigger;
    reason: QueryRefusedPauseReason;
    firstAt: number;
  }): Promise<void> {
    const { projectId, stored, reason, firstAt } = input;
    // A trace waits up to a tick for its first check, so the first one missed is that much older.
    const stoppedAt = Temporal.Instant.fromEpochMilliseconds(firstAt - TRIGGER_MICROBATCH_TICK_MS);
    const paused = await this.deps.triggers.update({
      id: stored.id,
      projectId,
      active: false,
      pausedReason: reason,
      pausedAt: toDate(stoppedAt),
    });
    const fields = { projectId, triggerId: stored.id, reason };
    this.deps.notices.onAutoPaused("query_refused");
    this.deps.notices.warn(
      fields,
      "Automation paused: the privacy settings hide what its query reads",
    );
    try {
      await this.releaseSlackConnection({ projectId, paused });
    } catch (error) {
      this.deps.notices.error(
        { ...fields, error: messageOf(error) },
        "A paused automation's Slack connection could not be released",
      );
    }
    await this.notifyOnce({ projectId, paused, reason, firstAt, stoppedAt });
  }

  private async releaseSlackConnection({
    projectId,
    paused,
  }: {
    projectId: string;
    paused: Trigger;
  }): Promise<void> {
    if (paused.action !== "SEND_SLACK_MESSAGE") return;
    await this.deps.slackConnections.updateConnectionClaim({
      projectId,
      trigger: { id: paused.id, name: paused.name },
      before: { actionParams: paused.actionParams, active: true },
      after: { actionParams: paused.actionParams, active: false },
    });
  }

  /** One mail per pause. A mail that cannot be sent is logged and leaves the pause in place. */
  private async notifyOnce(input: {
    projectId: string;
    paused: Trigger;
    reason: QueryRefusedPauseReason;
    firstAt: number;
    stoppedAt: Instant;
  }): Promise<void> {
    const { projectId, paused, reason, firstAt, stoppedAt } = input;
    const scope = { projectId, triggerId: paused.id };
    try {
      const lease = await this.deps.claims.claimOnce(
        `automation-query-refused-mail:${paused.id}:${firstAt}`,
      );
      if (lease === "already-claimed") return;
      const to = await this.deps.notices.notificationRecipients(scope);
      if (to.length === 0) {
        this.deps.notices.info(scope, "No recipients for an automation paused by privacy settings");
        return;
      }
      await this.deps.notices.sendQueryRefusedEmail({
        to,
        automationName: paused.name,
        projectName: await this.deps.notices.projectName(projectId),
        withheld: withheldWordsOf(reason),
        stoppedAt: mailTimeOf(stoppedAt),
        actionUrl: await this.deps.notices.automationUrl(scope),
      });
    } catch (error) {
      this.deps.notices.error(
        { ...scope, error: messageOf(error) },
        "The mail about an automation paused by privacy settings could not be sent",
      );
    }
  }
}

/** Per query text: an edited query starts its own count. */
function firstRefusalKey(trigger: RefusedTrigger): string {
  return `automation-query-refused:${trigger.id}:${triggerQueryDigest(trigger.query)}`;
}

const MAIL_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

function mailTimeOf(instant: Instant): string {
  return `${MAIL_TIME.format(toDate(instant))} UTC`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
