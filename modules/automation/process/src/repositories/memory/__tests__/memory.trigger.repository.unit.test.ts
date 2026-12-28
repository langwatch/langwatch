/** Spec: modules/automation/specs/trigger-query.feature */
import { describe, expect, it } from "vitest";

import { MemoryAutomationStore } from "../memory.automation.store.ts";
import { MemoryTriggerRepository } from "../memory.trigger.repository.ts";

const CHECKED = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const SAVED = "SELECT TraceId FROM traces WHERE TotalCost > 2";

describe("MemoryTriggerRepository.update", () => {
  /** @scenario "A query that changes while its automation is switched on is not switched on unchecked" */
  it("refuses a switch on whose checked query is saved over at the same time", async () => {
    const triggers = MemoryTriggerRepository.create(MemoryAutomationStore.create());
    const { id, projectId } = await triggers.create({
      projectId: "project-1",
      name: "Refunds",
      action: "SEND_EMAIL",
      actionParams: {},
      filters: {},
      query: CHECKED,
      active: false,
    });

    const [saved, switched] = await Promise.allSettled([
      triggers.update({ id, projectId, query: SAVED }),
      triggers.update({ id, projectId, active: true }, { query: CHECKED }),
    ]);

    expect(saved.status).toBe("fulfilled");
    expect(switched).toMatchObject({
      status: "rejected",
      reason: { code: "trigger_query_changed" },
    });
    expect(await triggers.findById({ triggerId: id, projectId })).toMatchObject({
      query: SAVED,
      active: false,
    });
  });
});
