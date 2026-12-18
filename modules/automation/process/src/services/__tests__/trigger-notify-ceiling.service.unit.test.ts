/**
 * @vitest-environment node
 * @see modules/automation/specs/trigger-follow-up-lifecycle.feature
 */
import { frozenAt } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { TriggerNotifyCeilingService } from "../../features/settlement/services/trigger-notify-ceiling.service.ts";
import { MemoryAutomationPersistCapRepository } from "../../repositories/memory/memory.automation-persist-cap.repository.ts";
import { deriveCeilingNoticeSlotId } from "../../rules/trigger-notify-ceiling.rules.ts";

const NOTICE = { projectId: "project-1", triggerId: "trigger-1" };

describe("TriggerNotifyCeilingService", () => {
  describe("given yesterday's ceiling notice was recorded as sent", () => {
    /** @scenario "A ceiling notice redelivered on a later day counts toward that day" */
    it("counts the same digest's notice recorded again today toward today", async () => {
      const clock = frozenAt("2026-12-17T23:00:00Z");
      const ceiling = TriggerNotifyCeilingService.create({
        notifyCaps: MemoryAutomationPersistCapRepository.create({ admission: true }),
        clock,
      });
      await ceiling.recordNoticeSent({ ...NOTICE, messageKey: "digest-1" });
      clock.set("2026-12-18T01:00:00Z");
      expect(await ceiling.noticeSentToday({ ...NOTICE, unlisted: 3 })).toBe(false);

      await ceiling.recordNoticeSent({ ...NOTICE, messageKey: "digest-1" });

      expect(await ceiling.noticeSentToday({ ...NOTICE, unlisted: 3 })).toBe(true);
    });

    it("counts a retry of today's notice once", async () => {
      const notifyCaps = MemoryAutomationPersistCapRepository.create({ admission: true });
      const clock = frozenAt("2026-12-18T10:00:00Z");
      const ceiling = TriggerNotifyCeilingService.create({ notifyCaps, clock });

      await ceiling.recordNoticeSent({ ...NOTICE, messageKey: "digest-1" });
      await ceiling.recordNoticeSent({ ...NOTICE, messageKey: "digest-1" });

      const [counted] = await notifyCaps.findCounts({
        projectId: NOTICE.projectId,
        triggerIds: [deriveCeilingNoticeSlotId(NOTICE.triggerId)],
        now: clock.now(),
      });
      expect(counted?.count).toBe(1);
    });
  });
});
