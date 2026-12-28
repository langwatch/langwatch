/**
 * @vitest-environment node
 * Spec: modules/automation/specs/trigger-follow-up-lifecycle.feature
 */
import { describe, expect, it } from "vitest";

import {
  createPublicApiRig,
  readTrigger,
  triggerRow,
} from "./automation-rest-redaction.fixture.ts";

const ROWS = [
  triggerRow({ id: "trigger_paused", action: "SEND_EMAIL", monitorId: "monitor_paused" }),
  triggerRow({ id: "trigger_live", action: "SEND_EMAIL", monitorId: "monitor_live" }),
  triggerRow({ id: "trigger_plain", action: "SEND_EMAIL" }),
];

function rig() {
  return createPublicApiRig({
    rows: ROWS,
    query: { monitorIds: ["monitor_live"], pausedMonitorIds: ["monitor_paused"] },
  });
}

describe("Feature: the public API says when an automation is paused with its evaluation", () => {
  /** @scenario "The REST list and get say when an automation is paused with its evaluation" */
  it("answers pausedWithEvaluation on the list, per automation", async () => {
    const response = await rig().api.get("/api/triggers");

    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string; pausedWithEvaluation: boolean }[];
    expect(
      Object.fromEntries(body.map(({ id, pausedWithEvaluation }) => [id, pausedWithEvaluation])),
    ).toEqual({ trigger_paused: true, trigger_live: false, trigger_plain: false });
  });

  /** @scenario "The REST list and get say when an automation is paused with its evaluation" */
  it("answers pausedWithEvaluation on a get and on a toggle", async () => {
    const api = rig().api;

    const paused = await api.get("/api/triggers/trigger_paused");
    const live = await api.get("/api/triggers/trigger_live");
    const enabled = await api.post("/api/triggers/trigger_paused/enable", {});

    expect(await readTrigger(paused)).toMatchObject({ pausedWithEvaluation: true });
    expect(await readTrigger(live)).toMatchObject({ pausedWithEvaluation: false });
    expect(await readTrigger(enabled)).toMatchObject({ pausedWithEvaluation: true });
  });

  /** @scenario "A write whose pause status cannot be read is refused before it lands" */
  it("refuses a toggle or a rename before writing when the pause status cannot be read", async () => {
    const failing = createPublicApiRig({
      rows: ROWS,
      query: { pausedMonitorIds: ["monitor_paused"], pauseReadFails: true },
    });

    const disabled = await failing.api.post("/api/triggers/trigger_paused/disable", {});
    const renamed = await failing.api.patch("/api/triggers/trigger_paused", { name: "Renamed" });

    expect(disabled.status).toBe(500);
    expect(renamed.status).toBe(500);
    expect(failing.rows.get("trigger_paused")).toMatchObject({
      active: true,
      name: "Error spike",
    });
  });
});
