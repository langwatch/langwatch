/** Spec: modules/automation/specs/trigger-query-microbatch.feature */
import { describe, expect, it } from "vitest";

import { TRIGGER_MICROBATCH_TICK_MS } from "../../../../rules/automation-microbatch.rules.ts";
import { AutomationQueryRefusalLateService } from "../automation-query-refusal-late.service.ts";
import { OUTPUT_QUERY, refusalRig } from "./automation-query-refusal.fixture.ts";

const START = Date.UTC(2026, 11, 24, 9, 0, 0);
const REFUSED = { trigger: { id: "trigger-1", query: OUTPUT_QUERY }, gates: ["output"] };

function rigAt(options: Partial<Parameters<typeof refusalRig>[0]> = {}) {
  const time = { now: START };
  const rig = refusalRig({ triggers: [{ id: "trigger-1" }], now: () => time.now, ...options });
  const refuse = (gates = REFUSED.gates) =>
    rig.refusals.record({ ...REFUSED, gates, projectId: "project_1" });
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
      rows.set("trigger-1", { ...row, active: true, pausedReason: null, pausedAt: null });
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
    const record = () => late.record({ ...REFUSED, projectId: "project_1", at: time.now });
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
