import {
  isMatchEverythingTrigger,
  RUNAWAY_PAUSE_REASON,
  type AutomationPersistCapBreach,
} from "@langwatch/automation-contract";
import { toDate, type Instant } from "@langwatch/time";

import type { AutomationRunawayNotice } from "../../../channels/automation-runaway-notice.channel.ts";
import type { AutomationRunawayRepository } from "../../../repositories/automation-runaway.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import type { AutomationSlackConnectionService } from "../../slack/services/automation-slack-connection.service.ts";

export { RUNAWAY_PAUSE_REASON };

const PAUSE_ATTEMPT_CLAIM_SECONDS = 60;
const CONTAINMENT_CHECK_CLAIM_SECONDS = 60;
const RUNAWAY_TRAFFIC_SHARE = 0.9;
const RUNAWAY_MIN_PROJECT_TRACES = 100;

/** The full set of collaborator capabilities this service reads. */
type RunawayCollaborator = AutomationRunawayRepository &
  AutomationRunawayNotice &
  AutomationRunawaySignals;

/** Private, process-lifetime collaborator for claim-gated containment. */
export class RunawayContainmentService {
  private readonly runaway: RunawayCollaborator;
  private readonly triggers: TriggerRepository;
  private readonly clock: AutomationClock;
  private readonly slackConnections: Pick<
    AutomationSlackConnectionService,
    "updateConnectionClaim"
  >;

  private constructor(input: {
    runaway: RunawayCollaborator;
    triggers: TriggerRepository;
    clock: AutomationClock;
    slackConnections: Pick<AutomationSlackConnectionService, "updateConnectionClaim">;
  }) {
    this.runaway = input.runaway;
    this.triggers = input.triggers;
    this.clock = input.clock;
    this.slackConnections = input.slackConnections;
  }

  static create(input: {
    runaway: RunawayCollaborator;
    triggers: TriggerRepository;
    clock: AutomationClock;
    slackConnections: Pick<AutomationSlackConnectionService, "updateConnectionClaim">;
  }): RunawayContainmentService {
    return new RunawayContainmentService(input);
  }

  async handle(input: AutomationPersistCapBreach): Promise<void> {
    const { trigger, projectId, cap, skipped } = input;
    const now = this.clock.now();
    const dayBucket = Math.floor(now.epochMilliseconds / 86_400_000);
    try {
      this.runaway.onCeilingBreach();
      if (
        (await this.runaway.claimOnce(
          // Per breached day, so one replayed day's check cannot suppress another's.
          `automation-containment-check:${trigger.id}:${input.day}`,
          CONTAINMENT_CHECK_CLAIM_SECONDS,
        )) === "already-claimed"
      ) {
        return;
      }
      // After the claim: every match past the ceiling breaches, so this logs once per window.
      this.runaway.warn(
        { projectId, triggerId: trigger.id, cap, count: input.count, skipped },
        "Automation passed its daily ceiling on confirmed matches; further matches are being skipped for the rest of the UTC day",
      );

      if (await this.isMisconfigured(input)) {
        await this.pauseAndNotify(input, now, dayBucket);

        return;
      }

      await this.notifyOncePerDay(
        input,
        "ceiling_reached",
        `automation-cap-mail:${trigger.id}:${dayBucket}`,
      );
    } catch (error) {
      this.runaway.onContainmentFailed();
      this.runaway.error(
        {
          projectId,
          triggerId: trigger.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "Runaway containment failed; the automation was not contained",
      );
    }
  }

  private async isMisconfigured(input: AutomationPersistCapBreach): Promise<boolean> {
    if (isMatchEverythingTrigger(input.trigger)) {
      return true;
    }

    // Traffic over the same UTC day the breached counter covers (#8893): a
    // replayed backlog is compared with its own day's traces, not with today's.
    const projectTraces = await this.runaway.countProjectTracesOnDay({
      projectId: input.projectId,
      day: input.day,
    });

    return (
      projectTraces >= RUNAWAY_MIN_PROJECT_TRACES &&
      input.count >= projectTraces * RUNAWAY_TRAFFIC_SHARE
    );
  }

  private async pauseAndNotify(
    input: AutomationPersistCapBreach,
    now: Instant,
    dayBucket: number,
  ): Promise<void> {
    if (
      (await this.runaway.claimOnce(
        `automation-pause:${input.trigger.id}`,
        PAUSE_ATTEMPT_CLAIM_SECONDS,
      )) === "already-claimed"
    ) {
      return;
    }

    const paused = await this.triggers.update({
      id: input.trigger.id,
      projectId: input.projectId,
      active: false,
      pausedReason: RUNAWAY_PAUSE_REASON,
      pausedAt: toDate(now),
    });
    if (paused.action === "SEND_SLACK_MESSAGE" && !paused.deleted) {
      await this.slackConnections.updateConnectionClaim({
        projectId: input.projectId,
        trigger: { id: paused.id, name: paused.name },
        before: { actionParams: paused.actionParams, active: true },
        after: { actionParams: paused.actionParams, active: false },
      });
    }
    this.runaway.onAutoPaused(RUNAWAY_PAUSE_REASON);
    this.runaway.error(
      {
        projectId: input.projectId,
        triggerId: input.trigger.id,
        cap: input.cap,
        count: input.count,
      },
      "Automation paused for runaway volume: its confirmed matches cover essentially all of the project's traffic",
    );
    await this.notifyOncePerDay(
      input,
      "paused",
      `automation-pause-mail:${input.trigger.id}:${dayBucket}`,
    );
  }

  private async notifyOncePerDay(
    input: AutomationPersistCapBreach,
    kind: "ceiling_reached" | "paused",
    claimKey: string,
  ): Promise<void> {
    const lease = await this.runaway.claimOnce(claimKey);
    if (lease === "already-claimed") {
      return;
    }

    try {
      await this.notify(input, kind);
    } catch (error) {
      await this.runaway.releaseClaim(lease);

      throw error;
    }
  }

  private async notify(
    input: AutomationPersistCapBreach,
    kind: "ceiling_reached" | "paused",
  ): Promise<void> {
    const to = await this.runaway.notificationRecipients({
      projectId: input.projectId,
      triggerId: input.trigger.id,
    });
    if (to.length === 0) {
      this.runaway.info(
        { projectId: input.projectId, triggerId: input.trigger.id, kind },
        "No recipients to notify about an automation limit",
      );

      return;
    }

    // A paused automation is a mistake in the customer's own condition, so the
    // upgrade offer is gated on the kind rather than on whether it resolved.
    const nextStep =
      kind === "ceiling_reached" ? await this.runaway.findNextStep(input.projectId) : undefined;

    await this.runaway.sendLimitEmail({
      to,
      kind,
      automationName: input.trigger.name,
      projectName: await this.runaway.projectName(input.projectId),
      dailyCeiling: input.cap,
      skippedToday: input.skipped,
      actionUrl: await this.runaway.automationUrl({
        projectId: input.projectId,
        triggerId: input.trigger.id,
      }),
      ...(nextStep ? { nextStep } : {}),
    });
  }
}

/** Telemetry and logging the containment policy reports as it runs. */
export abstract class AutomationRunawaySignals {
  abstract onCeilingBreach(): void;
  abstract onAutoPaused(reason: string): void;
  abstract onContainmentFailed(): void;
  abstract error(fields: Record<string, unknown>, message: string): void;
  abstract warn(fields: Record<string, unknown>, message: string): void;
  abstract info(fields: Record<string, unknown>, message: string): void;
}
