import {
  queryRefusedPauseReason,
  withheldWordsOf,
  type QueryRefusedPauseReason,
  type Trigger,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { Temporal, toDate, type Instant } from "@langwatch/time";

import type { AutomationQueryRefusalNotice } from "../../../channels/automation-query-refusal-notice.channel.ts";
import type { AutomationRunawayRepository } from "../../../repositories/automation-runaway.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type {
  RefusedTriggerQuery,
  TriggerQueryRefusalRepository,
} from "../../../repositories/trigger-query-refusal.repository.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import { TRIGGER_MICROBATCH_TICK_MS } from "../../../rules/automation-microbatch.rules.ts";
import type { AutomationSlackClaimService } from "../../../services/automation-slack-claim.service.ts";
import type { AutomationRunawaySignals } from "../../runaway/services/runaway-containment.service.ts";

/** Refusals nearer each other than this are one tick's. */
const NEXT_TICK_AFTER_MS = TRIGGER_MICROBATCH_TICK_MS / 2;

type RefusedTrigger = Pick<TriggerSummary, "id"> & Readonly<{ query: string }>;

type RefusalNotices = Pick<
  AutomationRunawayRepository,
  "notificationRecipients" | "projectName" | "automationUrl"
> &
  AutomationQueryRefusalNotice &
  Pick<AutomationRunawaySignals, "onAutoPaused" | "error" | "warn" | "info">;

type AutomationQueryRefusalDeps = Readonly<{
  queryRefusals: TriggerQueryRefusalRepository;
  notices: RefusalNotices;
  triggers: Pick<TriggerRepository, "findById">;
  slackClaims: Pick<AutomationSlackClaimService, "releasingFirst">;
  clock: AutomationClock;
}>;

/** Another writer's save came before the pause, which then wrote nothing. */
class OvertakenPauseError extends Error {
  constructor() {
    super("another save came before the pause");
    this.name = "OvertakenPauseError";
  }
}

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

  /**
   * `at`: the tick the refused run was for, so its passes count as one, however late it was.
   * `readAt`: when the run began to read; an automation saved since is not counted against.
   */
  async record(input: {
    projectId: string;
    trigger: RefusedTrigger;
    gates: readonly string[];
    readAt: number;
    at?: number;
  }): Promise<AutomationQueryRefusalOutcome> {
    const { projectId, trigger, gates, readAt } = input;
    const refused = { projectId, triggerId: trigger.id, query: trigger.query };
    try {
      const at = input.at ?? this.deps.clock.now().epochMilliseconds;
      const first = await this.deps.queryRefusals.keepFirst({ ...refused, at, readAt });
      if (first.kind === "stopped") return "stopped";
      // Saved since this run began: what it read says nothing about the automation as it is now.
      if (first.kind === "edited" || at - first.firstAt < NEXT_TICK_AFTER_MS) return "waiting";

      return await this.pause({
        refused,
        reason: queryRefusedPauseReason(gates),
        firstAt: first.firstAt,
      });
    } catch (error) {
      this.deps.notices.error(
        { projectId, triggerId: trigger.id, error: messageOf(error) },
        "An automation whose query the privacy settings refuse could not be paused",
      );
      return "waiting";
    }
  }

  /**
   * The query ran, so an earlier refusal is not the first of two in a row. Throws when that cannot
   * be written: the run then counts as not done, never as an accepted one that left the refusal.
   */
  clear({ projectId, trigger }: { projectId: string; trigger: RefusedTrigger }): Promise<void> {
    return this.deps.queryRefusals.clear({
      projectId,
      triggerId: trigger.id,
      query: trigger.query,
    });
  }

  /** Tells of the pause only when its own write made it; another writer's save wins in silence. */
  private async pause(input: {
    refused: RefusedTriggerQuery;
    reason: QueryRefusedPauseReason;
    firstAt: number;
  }): Promise<AutomationQueryRefusalOutcome> {
    const { refused, reason, firstAt } = input;
    const { projectId } = refused;
    // A trace waits up to a tick for its first check, so the first one missed is that much older.
    const stoppedAt = Temporal.Instant.fromEpochMilliseconds(firstAt - TRIGGER_MICROBATCH_TICK_MS);
    const paused = await this.pauseAndRelease({
      ...refused,
      firstAt,
      reason,
      stoppedAt: stoppedAt.epochMilliseconds,
    });
    if (paused === undefined) return "waiting";
    const fields = { projectId, triggerId: paused.id, reason };
    this.deps.notices.onAutoPaused("query_refused");
    this.deps.notices.warn(
      fields,
      "Automation paused: the privacy settings hide what its query reads",
    );
    await this.notify({ projectId, paused, reason, stoppedAt });
    return "stopped";
  }

  /**
   * The Slack claim is released before the pause: one released after could drop the claim a member
   * renews by switching it on, and a release that fails leaves it on for the next tick to retry.
   */
  private async pauseAndRelease(
    pause: Parameters<TriggerQueryRefusalRepository["pause"]>[0],
  ): Promise<Trigger | undefined> {
    const { projectId, triggerId } = pause;
    const before = await this.deps.triggers.findById({ projectId, triggerId });
    if (!before?.active || before.deleted) return undefined;
    try {
      return await this.deps.slackClaims.releasingFirst({
        before,
        released: { ...before, active: false },
        write: async () => {
          const outcome = await this.deps.queryRefusals.pause(pause);
          if (outcome.kind === "overtaken") throw new OvertakenPauseError();
          return outcome.trigger;
        },
      });
    } catch (error) {
      if (error instanceof OvertakenPauseError) return undefined;
      throw error;
    }
  }

  /** A mail that cannot be sent is logged and leaves the pause in place. */
  private async notify(input: {
    projectId: string;
    paused: Trigger;
    reason: QueryRefusedPauseReason;
    stoppedAt: Instant;
  }): Promise<void> {
    const { projectId, paused, reason, stoppedAt } = input;
    const scope = { projectId, triggerId: paused.id };
    try {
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
