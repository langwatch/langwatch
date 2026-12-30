import { TRIGGER_NOTIFY_DAILY_CEILING } from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";

import type { AutomationPersistCapRepository } from "../../../repositories/automation-persist-cap.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import { derivePersistCapDay } from "../../../rules/persist-cap.rules.ts";
import { deriveCeilingNoticeSlotId } from "../../../rules/trigger-notify-ceiling.rules.ts";

const logger = createLogger("langwatch:automation:notify-ceiling");

/**
 * The daily ceiling of listed matches on a notify trigger, and the one notice a day it may send
 * once past it with nothing left to list (spec: trigger-follow-up-lifecycle.feature).
 */
export class TriggerNotifyCeilingService {
  static create(deps: {
    notifyCaps: Pick<AutomationPersistCapRepository, "consumeSlot" | "findCounts">;
    clock: AutomationClock;
  }): TriggerNotifyCeilingService {
    return new TriggerNotifyCeilingService(deps);
  }

  private constructor(
    private readonly deps: Readonly<{
      notifyCaps: Pick<AutomationPersistCapRepository, "consumeSlot" | "findCounts">;
      clock: AutomationClock;
    }>,
  ) {}

  /** Counts each candidate once per trace a day; those past the ceiling are only counted. */
  async split<T extends { traceId: string }>(input: {
    projectId: string;
    triggerId: string;
    candidates: readonly T[];
  }): Promise<{ listed: T[]; unlisted: number }> {
    const now = this.deps.clock.now();
    const day = derivePersistCapDay(now);
    const listed: T[] = [];
    let unlisted = 0;
    for (const candidate of input.candidates) {
      const slot = await this.deps.notifyCaps.consumeSlot({
        projectId: input.projectId,
        triggerId: input.triggerId,
        now,
        dedupKey: `${day}:${candidate.traceId}`,
      });
      if (slot.count <= TRIGGER_NOTIFY_DAILY_CEILING) listed.push(candidate);
      else unlisted += 1;
    }
    if (unlisted > 0) {
      logger.info(
        { projectId: input.projectId, triggerId: input.triggerId, unlisted },
        "Automation passed its daily ceiling of listed matches; the rest are counted only",
      );
    }
    return { listed, unlisted };
  }

  /**
   * Whether today's one digest of only the notice and its count already went out. Settlement runs
   * one trigger's digests in order, so reading before the send and recording after it holds the
   * line, and a failed send retried keeps its chance. A held digest logs why.
   */
  async noticeSentToday(input: {
    projectId: string;
    triggerId: string;
    unlisted: number;
  }): Promise<boolean> {
    const [counted] = await this.deps.notifyCaps.findCounts({
      projectId: input.projectId,
      triggerIds: [deriveCeilingNoticeSlotId(input.triggerId)],
      now: this.deps.clock.now(),
    });
    if ((counted?.count ?? 0) === 0) return false;
    logger.info(
      {
        projectId: input.projectId,
        triggerId: input.triggerId,
        unlisted: input.unlisted,
        reason: "ceiling_notice_already_sent_today",
      },
      "Held back a digest of only the ceiling notice: today's notice for this automation went out",
    );
    return true;
  }

  /**
   * Records that today's notice went out; a redelivery of the same digest the same UTC day counts
   * once, and one redelivered on a later day counts toward that day.
   */
  async recordNoticeSent(input: {
    projectId: string;
    triggerId: string;
    messageKey: string;
  }): Promise<void> {
    const now = this.deps.clock.now();
    await this.deps.notifyCaps.consumeSlot({
      projectId: input.projectId,
      triggerId: deriveCeilingNoticeSlotId(input.triggerId),
      now,
      dedupKey: `${derivePersistCapDay(now)}:${input.messageKey}`,
    });
  }
}
