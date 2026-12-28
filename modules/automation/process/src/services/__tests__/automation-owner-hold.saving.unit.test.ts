/**
 * Who a save keeps as the automation's last saver, and what the owner reads of a held one.
 * @vitest-environment node
 * @see modules/automation/specs/personal-project-owner-hold.feature
 */
import { OWNER_HOLD_REASON, TriggerAction } from "@langwatch/automation-contract";
import { frozenAt } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ADAM, OLIVE, OLIVES_PROJECT } from "../../__tests__/fixtures/owner-hold.fixture.ts";
import { createTestSlackConnections, NOTHING_HELD } from "../../__tests__/testing.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import {
  createPublicApiRig,
  triggerRow,
} from "../../transport/__tests__/automation-rest-redaction.fixture.ts";
import type { AutomationHolds } from "../automation-owner-hold.service.ts";
import { AutomationRowWriterService } from "../automation-row-writer.service.ts";
import { AutomationService } from "../automation.service.ts";
import { followUpRig, PROJECT } from "./fixtures/follow-up-actions.fixture.ts";

function automations(holds: Pick<AutomationHolds, "isHeld"> = NOTHING_HELD) {
  const triggers = MemoryTriggerRepository.create(MemoryAutomationStore.create());
  const automation = AutomationService.create({
    triggers,
    history: createApiFixture({}),
    suppressions: createApiFixture({}),
    names: createApiFixture({}),
    verifier: createApiFixture({}),
    reportSchedules: createApiFixture({}),
    clock: frozenAt(),
    customGraphs: createApiFixture({}),
    webhookDeliveries: createApiFixture({}),
    graph: createApiFixture({}),
    templates: createApiFixture({}),
    persistCaps: createApiFixture({}),
    slackConnections: createTestSlackConnections(),
    holds,
  });
  return { automation, triggers };
}

const EMAIL = {
  projectId: OLIVES_PROJECT,
  name: "Errors",
  action: TriggerAction.SEND_EMAIL,
  actionParams: { members: ["a@example.com"] },
  filters: { "traces.error": ["true"] },
};

describe("given somebody saves an automation", () => {
  /** @scenario "OH05 Every save keeps who made it" */
  it("keeps who created it, and who saved it from the drawer after that", async () => {
    const { automation } = automations();
    const rows = AutomationRowWriterService.create({ automation });
    const input = { ...EMAIL, templates: {} } as never;
    const write = { input, data: EMAIL as never, isGraphAlert: false };

    const created = await rows.write({ ...write, author: { id: OLIVE } });
    expect(created.savedById).toBe(OLIVE);

    const saved = await rows.write({
      ...write,
      input: { ...EMAIL, templates: {}, triggerId: created.id } as never,
      author: { id: ADAM },
    });
    expect(saved).toMatchObject({ id: created.id, savedById: ADAM });
  });

  /** @scenario "OH05 Every save keeps who made it" */
  it("keeps who replaced its filters, and nobody for a pause or a resume", async () => {
    const rig = followUpRig();
    await rig.seed({ id: "trigger-1", savedById: OLIVE });

    for (const active of [false, true]) {
      await rig.authoring.setActive({ projectId: PROJECT, triggerId: "trigger-1", active });
    }
    const resumed = await rig.triggers.findById({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(resumed).toMatchObject({ active: true, savedById: OLIVE });

    const replaced = await rig.authoring.replaceFilters({
      input: { projectId: PROJECT, triggerId: "trigger-1", filters: { "traces.error": ["true"] } },
      author: { id: ADAM },
    });
    expect(replaced.savedById).toBe(ADAM);
  });

  /** @scenario "OH05 Every save keeps who made it" */
  it("keeps who updated it by REST, and nobody for a disable", async () => {
    const row = triggerRow({ id: "trigger-1", action: "SEND_EMAIL", savedById: OLIVE });
    const rig = createPublicApiRig({ rows: [row] });
    const scope = { projectId: row.projectId, triggerId: row.id };

    await rig.service.setActive({ ...scope, active: false, saver: { userId: "user_1" } });
    expect(rig.rows.get(row.id)?.savedById).toBe(OLIVE);

    await rig.service.update({
      ...scope,
      actorId: ADAM,
      saver: { userId: ADAM },
      input: { name: "Renamed" },
    });
    expect(rig.rows.get(row.id)?.savedById).toBe(ADAM);
  });
});

describe("given an active automation that is held", () => {
  /** @scenario "OH06 The owner reads that an automation is held" */
  it("answers what happens next as paused until the owner saves it", async () => {
    const { automation, triggers } = automations({ isHeld: async () => true });
    await triggers.create({ ...EMAIL, id: "trigger-1", savedById: ADAM });

    await expect(
      automation.getNextFiring({ projectId: OLIVES_PROJECT, triggerId: "trigger-1" }),
    ).resolves.toEqual({
      kind: "paused",
      subject: "automation",
      pausedReason: OWNER_HOLD_REASON,
      pausedAt: null,
    });
  });
});
