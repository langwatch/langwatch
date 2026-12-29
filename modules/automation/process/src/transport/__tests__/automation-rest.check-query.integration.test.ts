/**
 * @vitest-environment node
 * `POST /api/v1/triggers/check-query` over the mounted door.
 * @see modules/automation/specs/trigger-match-preview.feature
 */
import type { TriggerQueryCheck, TriggerQueryCheckRequest } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { microbatchPlan } from "../../__tests__/testing.ts";
import { mountAutomationRest, TEST_CREDENTIAL, TEST_PROJECT } from "./automation-rest.harness.ts";

const PATH = "/api/v1/triggers/check-query";
const QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const selections = [{ text: "TraceId", alias: null }];

function mount(check: TriggerQueryCheck) {
  const asked: TriggerQueryCheckRequest[] = [];
  const api = mountAutomationRest({
    checkTriggerQueryForKey: async (request) => {
      asked.push(request);
      return check;
    },
  });
  return { api, asked };
}

describe("POST /api/v1/triggers/check-query", () => {
  /** @scenario "A checked query is answered over REST" */
  it("answers what the query reads, the time looked at and the trace ids", async () => {
    const { api, asked } = mount({
      valid: true,
      plan: microbatchPlan(),
      selections,
      matches: {
        status: "ready",
        window: { from: Date.UTC(2026, 11, 17), to: Date.UTC(2026, 11, 24) },
        traceIds: ["t1"],
        hasMore: false,
        hidesText: true,
      },
    });

    const response = await api.post(PATH, { query: QUERY, monitorId: "monitor_1" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      valid: true,
      kind: "AUTOMATION",
      subject: "traces",
      selections,
      matches: {
        from: "2026-12-17T00:00:00Z",
        to: "2026-12-24T00:00:00Z",
        traceIds: ["t1"],
        hasMore: false,
      },
      matchesUnavailable: null,
    });
    expect(asked).toEqual([
      {
        projectId: TEST_PROJECT.id,
        query: QUERY,
        monitorId: "monitor_1",
        by: { credential: TEST_CREDENTIAL },
      },
    ]);
  });

  /** @scenario "A value alert checked over a key lists no traces" */
  it("answers a value query as an alert that lists no traces", async () => {
    const { api } = mount({
      valid: true,
      plan: { ...microbatchPlan(), shape: "value" },
      selections: [{ text: "avg(Score)", alias: null }],
      matches: { status: "unavailable", reason: "value" },
    });

    const response = await api.post(PATH, { query: "SELECT avg(Score) FROM evaluations" });

    expect(await response.json()).toMatchObject({
      valid: true,
      kind: "ALERT",
      matches: null,
      matchesUnavailable: "value",
    });
  });

  /** @scenario "A key that may not read what the query reads is told so" */
  it("answers that the key lacks the permission", async () => {
    const { api } = mount({
      valid: true,
      plan: microbatchPlan(),
      selections,
      matches: { status: "unavailable", reason: "permission" },
    });

    const response = await api.post(PATH, { query: QUERY });

    expect(await response.json()).toMatchObject({
      valid: true,
      matches: null,
      matchesUnavailable: "permission",
    });
  });

  it("answers the issues of a query a save would refuse", async () => {
    const issues = [{ code: "monitor_mismatch", message: "Name the evaluation." }];
    const { api } = mount({ valid: false, issues });

    const response = await api.post(PATH, { query: QUERY });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ valid: false, issues });
  });

  it("refuses an empty query", async () => {
    const { api, asked } = mount({ valid: false, issues: [] });

    expect((await api.post(PATH, { query: " " })).status).toBe(422);
    expect(asked).toEqual([]);
  });
});
