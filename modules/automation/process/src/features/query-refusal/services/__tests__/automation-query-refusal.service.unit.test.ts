/** Spec: modules/automation/specs/trigger-query-microbatch.feature */
import type { Trigger } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { TRIGGER_MICROBATCH_TICK_MS } from "../../../../rules/automation-microbatch.rules.ts";
import { AutomationQueryRefusalLateService } from "../automation-query-refusal-late.service.ts";
import {
  OUTPUT_QUERY,
  refusalRig,
  type SlackClaimMove,
} from "./automation-query-refusal.fixture.ts";

const START = Date.UTC(2026, 11, 24, 9, 0, 0);
const REFUSED = { trigger: { id: "trigger-1", query: OUTPUT_QUERY }, gates: ["output"] };

function rigAt(options: Partial<Parameters<typeof refusalRig>[0]> = {}) {
  const time = { now: START };
  const rig = refusalRig({ triggers: [{ id: "trigger-1" }], now: () => time.now, ...options });
  const refuse = (gates = REFUSED.gates, readAt = time.now) =>
    rig.refusals.record({ ...REFUSED, gates, projectId: "project_1", readAt });
  return { ...rig, time, refuse };
}

describe("AutomationQueryRefusalService", () => {
  it("counts the refusals of one run as one", async () => {
    const { rows, refuse, time } = rigAt();
    expect(await refuse()).toBe("waiting");
    time.now += 5_000;
    expect(await refuse()).toBe("waiting");
    expect(rows.get("trigger-1")?.active).toBe(true);
  });

  /** @scenario "A query edited after it was read is not paused for its old text" */
  it("leaves an automation saved with another query active", async () => {
    const { rows, mails, refuse, time } = rigAt();
    await refuse();
    const row = rows.get("trigger-1");
    if (!row) throw new Error("no row");
    rows.set("trigger-1", { ...row, query: "SELECT TraceId FROM traces WHERE TotalCost > 1" });
    time.now += TRIGGER_MICROBATCH_TICK_MS;

    expect(await refuse()).toBe("waiting");
    expect(rows.get("trigger-1")?.active).toBe(true);
    expect(mails).toEqual([]);
  });

  /** @scenario "A query saved while its pause is decided is not paused" */
  it.each([
    ["saves another query", { query: "SELECT TraceId FROM traces WHERE TotalCost > 1" }],
    ["switches it off", { active: false }],
  ])("pauses and mails nothing when a member %s as the pause is decided", async (_what, change) => {
    const { rows, mails, pauses, refuse, time } = rigAt({
      onChecked: (stored) => {
        const row = stored.get("trigger-1");
        if (time.now > START && row) stored.set("trigger-1", { ...row, ...change });
      },
    });
    await refuse();
    time.now += TRIGGER_MICROBATCH_TICK_MS;

    expect(await refuse()).toBe("waiting");
    expect(rows.get("trigger-1")).toMatchObject({ ...change, pausedReason: null });
    expect(mails).toEqual([]);
    expect(pauses).toEqual([]);
  });

  /** @scenario "A refused run that began before the automation was last saved is not counted" */
  it("does not count the refusal of a run older than the last save", async () => {
    const { rows, mails, refuse, time } = rigAt();
    await refuse();
    time.now += TRIGGER_MICROBATCH_TICK_MS;
    const row = rows.get("trigger-1");
    if (!row) throw new Error("no row");
    rows.set("trigger-1", { ...row, updatedAt: new Date(time.now) });

    expect(await refuse(REFUSED.gates, time.now - 5_000)).toBe("waiting");
    expect(rows.get("trigger-1")?.active).toBe(true);
    expect(mails).toEqual([]);
    expect(await refuse()).toBe("stopped");
  });

  describe("given an automation that posts to Slack", () => {
    const SLACK_TRIGGER = {
      id: "trigger-1",
      action: "SEND_SLACK_MESSAGE",
      actionParams: { slackIntegrationId: "slack-1", slackChannelId: "channel-1" },
    } as const;

    function slackRig(release: (move: SlackClaimMove) => void) {
      const activeAtRelease: (boolean | undefined)[] = [];
      const rig = rigAt({
        triggers: [SLACK_TRIGGER],
        slackClaim: async (move) => {
          activeAtRelease.push(rig.rows.get("trigger-1")?.active);
          release(move);
        },
      });
      return { ...rig, activeAtRelease };
    }

    /** @scenario "The pause releases the Slack connection before it is written" */
    it("releases its connection while the automation is still on", async () => {
      const moves: SlackClaimMove[] = [];
      const { rows, refuse, time, activeAtRelease } = slackRig((move) => moves.push(move));
      await refuse();
      time.now += TRIGGER_MICROBATCH_TICK_MS;

      expect(await refuse()).toBe("stopped");
      expect(moves[0]).toMatchObject({ before: { active: true }, after: { active: false } });
      expect(moves.some(({ after }) => after?.active)).toBe(false);
      expect(activeAtRelease[0]).toBe(true);
      expect(rows.get("trigger-1")?.active).toBe(false);
    });

    const OTHER_QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";

    /** The connection as claimed so far, over a member who saves another query before the pause. */
    function overtakenRig(onClaimedAgain: (rows: Map<string, Trigger>) => void = () => {}) {
      const claim = { isHeld: true };
      const rig = rigAt({
        triggers: [SLACK_TRIGGER],
        onChecked: (stored) => {
          const row = stored.get("trigger-1");
          if (rig.time.now > START && row) stored.set("trigger-1", { ...row, query: OTHER_QUERY });
        },
        slackClaim: async ({ after }) => {
          claim.isHeld = after?.active ?? false;
          if (claim.isHeld) onClaimedAgain(rig.rows);
        },
      });
      return { ...rig, claim };
    }

    /** @scenario "A pause overtaken by a save gives the Slack connection back" */
    it("claims its connection again when another query is saved before the pause", async () => {
      const { rows, mails, refuse, time, claim } = overtakenRig();
      await refuse();
      time.now += TRIGGER_MICROBATCH_TICK_MS;

      expect(await refuse()).toBe("waiting");
      expect(rows.get("trigger-1")).toMatchObject({ active: true, query: OTHER_QUERY });
      expect(claim.isHeld).toBe(true);
      expect(mails).toEqual([]);
    });

    /** @scenario "A Slack connection given back while the automation is switched off is released" */
    it.each([
      ["switched off", { active: false }],
      ["deleted", { active: false, deleted: true }],
    ])("releases it again when the automation is %s as it is claimed", async (_what, change) => {
      const { rows, refuse, time, claim } = overtakenRig((stored) => {
        const row = stored.get("trigger-1");
        if (row) stored.set("trigger-1", { ...row, ...change });
      });
      await refuse();
      time.now += TRIGGER_MICROBATCH_TICK_MS;

      expect(await refuse()).toBe("waiting");
      expect(rows.get("trigger-1")).toMatchObject(change);
      expect(claim.isHeld).toBe(false);
    });

    /** @scenario "A Slack connection that cannot be released is tried again on the next tick" */
    it("stays on when the release fails, and pauses on the next refused tick", async () => {
      let isDown = true;
      const { rows, mails, refuse, time } = slackRig(() => {
        if (isDown) throw new Error("the connections could not be read");
      });
      await refuse();
      time.now += TRIGGER_MICROBATCH_TICK_MS;

      expect(await refuse()).toBe("waiting");
      expect(rows.get("trigger-1")?.active).toBe(true);
      expect(mails).toEqual([]);

      isDown = false;
      time.now += TRIGGER_MICROBATCH_TICK_MS;
      expect(await refuse()).toBe("stopped");
      expect(rows.get("trigger-1")?.active).toBe(false);
      expect(mails).toHaveLength(1);
    });
  });

  it("says an automation a member switched off has stopped, and mails nothing", async () => {
    const { rows, mails, refuse, time } = rigAt({
      triggers: [{ id: "trigger-1", active: false }],
    });
    await refuse();
    time.now += TRIGGER_MICROBATCH_TICK_MS;

    expect(await refuse()).toBe("stopped");
    expect(rows.get("trigger-1")?.pausedReason).toBeNull();
    expect(mails).toEqual([]);
  });

  it("pauses again, with another email, when it is switched back on unchanged", async () => {
    const { rows, mails, refuse, time } = rigAt();
    for (let pause = 0; pause < 2; pause++) {
      const row = rows.get("trigger-1");
      if (!row) throw new Error("no row");
      const updatedAt = new Date(time.now);
      rows.set("trigger-1", { ...row, active: true, pausedReason: null, updatedAt });
      expect(await refuse(["input", "output"])).toBe("waiting");
      time.now += TRIGGER_MICROBATCH_TICK_MS;
      expect(await refuse(["input", "output"])).toBe("stopped");
    }
    expect(rows.get("trigger-1")?.pausedReason).toBe("query_refused:input,output");
    expect(mails.map(({ withheld }) => withheld)).toEqual([
      "trace input and output",
      "trace input and output",
    ]);
  });

  it("waits, and pauses nothing, before a mailer is bound", async () => {
    const late = AutomationQueryRefusalLateService.create();
    const { refusals, rows, time } = rigAt();
    const record = () =>
      late.record({ ...REFUSED, projectId: "project_1", at: time.now, readAt: time.now });
    await record();
    time.now += TRIGGER_MICROBATCH_TICK_MS;
    expect(await record()).toBe("waiting");

    late.bind(refusals);
    await record();
    time.now += TRIGGER_MICROBATCH_TICK_MS;
    expect(await record()).toBe("stopped");
    expect(rows.get("trigger-1")?.active).toBe(false);
  });
});
