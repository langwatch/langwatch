/** Spec: modules/automation/specs/trigger-query-microbatch.feature */
import type { Trigger } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { triggerRow } from "../../transport/__tests__/automation-rest-redaction.fixture.ts";
import { AutomationSlackClaimService } from "../automation-slack-claim.service.ts";

/** The claims of a Slack automation whose stored row is `stored.row`. */
function claimRig() {
  const before = triggerRow({
    id: "trigger-1",
    action: "SEND_SLACK_MESSAGE",
    active: true,
    actionParams: { slackIntegrationId: "slack-1" },
  });
  const stored: { row: Trigger; isReadable: boolean } = { row: before, isReadable: true };
  const claim = { isHeld: true };
  const held = new Set([JSON.stringify(before.actionParams)]);
  const released: string[] = [];
  /** What another writer does right after the row is read. */
  const meanwhile: { act: () => void } = { act: () => undefined };
  const claims = AutomationSlackClaimService.create({
    slackConnections: {
      updateConnectionClaim: async ({ before: from, after }) => {
        if (from?.active) {
          held.delete(JSON.stringify(from.actionParams));
          released.push(JSON.stringify(from.actionParams));
        }
        if (after?.active) held.add(JSON.stringify(after.actionParams));
        claim.isHeld = after?.active ?? false;
      },
    },
    triggers: {
      findById: async () => {
        if (!stored.isReadable) throw new Error("the row could not be read");
        const { row } = stored;
        meanwhile.act();
        return row;
      },
    },
  });
  return { before, stored, claim, held, released, meanwhile, claims };
}

describe("AutomationSlackClaimService.releasingFirst", () => {
  /** @scenario "Switching off releases a Slack connection claimed again meanwhile" */
  it.each([
    ["switched off", { active: false }],
    ["deleted", { active: false, deleted: true }],
  ])("ends with no claim when another writer claims while it is %s", async (_what, change) => {
    const { before, stored, claim, claims } = claimRig();
    const after = { ...before, ...change };

    const written = await claims.releasingFirst({
      before,
      released: after,
      write: async () => {
        claim.isHeld = true;
        stored.row = after;
        return after;
      },
    });

    expect(written).toBe(after);
    expect(claim.isHeld).toBe(false);
  });

  /** @scenario "Switching off releases the Slack connection an automation moved to just before" */
  it.each([
    ["switched off", { active: false }],
    ["deleted", { active: false, deleted: true }],
  ])("releases the connection it moved to just before it is %s", async (_what, change) => {
    const { before, stored, held, claims } = claimRig();
    const moved = { ...before, actionParams: { slackIntegrationId: "slack-2" } };
    held.add(JSON.stringify(moved.actionParams));

    await claims.releasingFirst({
      before,
      released: { ...before, ...change },
      write: async () => {
        stored.row = { ...moved, ...change };
        return stored.row;
      },
    });

    expect([...held]).toEqual([]);
  });

  /** @scenario "An automation switched on again while its old connection is released keeps its claim" */
  it("releases nothing of a row switched on again after it was read", async () => {
    const { before, stored, held, released, meanwhile, claims } = claimRig();
    const moved = { ...before, actionParams: { slackIntegrationId: "slack-2" } };
    const movedClaim = JSON.stringify(moved.actionParams);
    meanwhile.act = () => {
      stored.row = moved;
      held.add(movedClaim);
    };

    await claims.releasingFirst({
      before,
      released: { ...before, active: false },
      write: async () => {
        stored.row = { ...moved, active: false };
        return stored.row;
      },
    });

    expect(released).not.toContain(movedClaim);
    expect([...held]).toEqual([movedClaim]);
  });

  it("keeps it released after a change that is written, when the row cannot be read", async () => {
    const { before, stored, claim, claims } = claimRig();
    const off = { ...before, active: false };
    stored.isReadable = false;

    await claims.releasingFirst({ before, released: off, write: async () => off });

    expect(claim.isHeld).toBe(false);
  });

  it("takes it back after a change that is not written, when the row cannot be read", async () => {
    const { before, stored, claim, claims } = claimRig();
    stored.isReadable = false;

    const refused = claims.releasingFirst({
      before,
      released: { ...before, active: false },
      write: () => Promise.reject(new Error("the change could not be written")),
    });

    await expect(refused).rejects.toThrow("could not be written");
    expect(claim.isHeld).toBe(true);
  });

  it("keeps the claim of an automation switched on again right after", async () => {
    const { before, stored, claim, claims } = claimRig();
    const off = { ...before, active: false };

    await claims.releasingFirst({
      before,
      released: off,
      write: async () => {
        stored.row = before;
        return off;
      },
    });

    expect(claim.isHeld).toBe(true);
  });
});
