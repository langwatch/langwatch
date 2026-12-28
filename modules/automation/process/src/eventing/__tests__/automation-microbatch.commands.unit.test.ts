/** @see modules/automation/specs/trigger-query-microbatch.feature */
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it, vi } from "vitest";

import { RunTriggerMicrobatchCommand } from "../automation-microbatch.commands.ts";
import { RUN_TRIGGER_MICROBATCH_COMMAND_TYPE } from "../automation-microbatch.process.ts";

describe("RunTriggerMicrobatchCommand", () => {
  /** @scenario "A trigger run is told the tick it is for" */
  it("passes the scheduled time as the run's tick", async () => {
    const runProject = vi.fn(async () => undefined);
    const tickAt = Date.UTC(2026, 11, 24, 9, 15);

    await RunTriggerMicrobatchCommand.create({ runProject }).handle({
      tenantId: createTenantId("project-a"),
      aggregateId: "project-a",
      type: RUN_TRIGGER_MICROBATCH_COMMAND_TYPE,
      data: { tenantId: "project-a", occurredAt: tickAt },
    });

    expect(runProject).toHaveBeenCalledWith({ projectId: "project-a", tickAt });
  });
});
