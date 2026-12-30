/**
 * @vitest-environment node
 * @see modules/staff-access/specs/staff-access-pages.feature
 */
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { RecordStaffAccessRequestChangedCommandData } from "../../eventing/staff-access-request.commands.ts";
import { StaffAccessRequestFactsService } from "../staff-access-request-facts.service.ts";

describe("when the operators cannot be listed", () => {
  /** @scenario "A step is recorded for its owner when the operators cannot be listed" */
  it("records the step for its owner", async () => {
    const steps: RecordStaffAccessRequestChangedCommandData[] = [];
    const facts = StaffAccessRequestFactsService.create({
      ops: {
        listPlatformOperators: async () => {
          throw new Error("operators unavailable");
        },
      },
      now: nowInstant,
    });
    facts.connect({
      recordRequestChanged: {
        send: async (step) => {
          steps.push(step);
        },
      },
    });

    await facts.changed({ row: { id: "sar_1", ownerUserId: "user_olivia" }, change: "requested" });

    expect(steps).toMatchObject([
      { tenantId: "user_olivia", requestId: "sar_1", change: "requested" },
    ]);
  });
});
