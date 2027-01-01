/** Spec: modules/automation/specs/trigger-query-microbatch.feature */
import type { Trigger } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { triggerRow } from "../../transport/__tests__/automation-rest-redaction.fixture.ts";
import { AutomationSlackClaimService } from "../automation-slack-claim.service.ts";

/** The Slack connection a row names; none for one that still stores a webhook of its own. */
function connectionsOf(row: { actionParams: unknown }): string[] {
  const { slackIntegrationId } = z
    .object({ slackIntegrationId: z.string().optional() })
    .parse(row.actionParams);
  return slackIntegrationId ? [slackIntegrationId] : [];
}

/** The claims of a Slack automation whose stored row is `stored.row`. */
function claimRig(actionParams: Record<string, string> = { slackIntegrationId: "slack-1" }) {
  const before = triggerRow({
    id: "trigger-1",
    action: "SEND_SLACK_MESSAGE",
    active: true,
    actionParams,
  });
  const stored: { row: Trigger; isReadable: boolean } = { row: before, isReadable: true };
  const claim = { isHeld: true };
  const held = new Set(connectionsOf(before));
  const released: string[] = [];
  /** What another writer does right after the row is read. */
  const meanwhile: { act: () => void } = { act: () => undefined };
  const claims = AutomationSlackClaimService.create({
    slackConnections: {
      updateConnectionClaim: async ({ before: from, after }) => {
        const kept = after?.active ? connectionsOf(after) : [];
        const left = from?.active ? connectionsOf(from).filter((id) => !kept.includes(id)) : [];
        for (const connection of left) {
          held.delete(connection);
          released.push(connection);
        }
        for (const connection of kept) held.add(connection);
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
    held.add("slack-2");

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

  /** An automation on slack-1, moved to slack-2 and paused, then switched on as `again`. */
  async function pausedWhileMovedThenOn(again: Record<string, string>) {
    const rig = claimRig();
    const { before, stored, held, meanwhile, claims } = rig;
    const moved = { ...before, actionParams: { slackIntegrationId: "slack-2" } };
    const on = { ...before, actionParams: again };
    held.add("slack-2");
    meanwhile.act = () => {
      stored.row = on;
      for (const connection of connectionsOf(on)) held.add(connection);
    };

    await claims.releasingFirst({
      before,
      released: { ...before, active: false },
      write: async () => {
        stored.row = { ...moved, active: false };
        return stored.row;
      },
    });
    return rig;
  }

  /** @scenario "An automation switched on again while its old connection is released keeps its claim" */
  it.each([
    ["as it was", { slackIntegrationId: "slack-2" }],
    ["on another channel", { slackIntegrationId: "slack-2", slackChannelId: "C2" }],
  ])("releases nothing of a row switched on again %s after it was read", async (_what, again) => {
    const { held, released } = await pausedWhileMovedThenOn(again);

    expect(released).not.toContain("slack-2");
    expect([...held]).toEqual(["slack-2"]);
  });

  /** @scenario "An automation switched on with another connection releases the one it was paused on" */
  it("releases the connection it was paused on when it is switched on with a third", async () => {
    const { held } = await pausedWhileMovedThenOn({ slackIntegrationId: "slack-3" });

    expect([...held]).toEqual(["slack-3"]);
  });

  const WEBHOOK = { slackWebhook: "https://hooks.slack.com/services/T0/B0/x" };
  const CONNECTED = { slackIntegrationId: "slack-1" };

  /** @scenario "Pausing an automation that still stores a Slack webhook leaves the claim its row needs" */
  it.each([
    ["is stored as it was", { active: false, actionParams: WEBHOOK }, []],
    ["moved to a connection just before", { active: false, actionParams: CONNECTED }, []],
    ["is switched on with a connection", { active: true, actionParams: CONNECTED }, ["slack-1"]],
  ])("claims only what it needs when a paused webhook automation %s", async (_what, row, left) => {
    const { before, stored, held, claims } = claimRig(WEBHOOK);
    const off = { ...before, active: false };

    await claims.releasingFirst({
      before,
      released: off,
      write: async () => {
        stored.row = { ...before, ...row };
        for (const connection of connectionsOf(row)) held.add(connection);
        return off;
      },
    });

    expect([...held]).toEqual(left);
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
