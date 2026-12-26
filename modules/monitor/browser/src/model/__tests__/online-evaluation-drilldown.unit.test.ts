import { describe, expect, it } from "vitest";

import { resultTracesHrefOf, traceLeadMsOf } from "../online-evaluation-drilldown.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const leadOf = (overrides: Partial<Parameters<typeof traceLeadMsOf>[0]>) =>
  traceLeadMsOf({
    level: "trace",
    batchSpanMs: DAY_MS,
    quietMinutes: null,
    threadIdleTimeoutSeconds: null,
    ...overrides,
  });

describe("traceLeadMsOf", () => {
  /** @scenario "A conversation or batch evaluation's links reach back to the traces it judged" */
  it("reads no lead for a trace evaluation", () => {
    expect(leadOf({ level: "trace" })).toBe(0);
  });

  /** @scenario "A conversation or batch evaluation's links reach back to the traces it judged" */
  it("reaches back over a conversation's quiet period and an hour", () => {
    expect(leadOf({ level: "conversation", quietMinutes: 120 })).toBe(120 * MINUTE_MS + HOUR_MS);
    expect(leadOf({ level: "thread", threadIdleTimeoutSeconds: 600 })).toBe(
      10 * MINUTE_MS + HOUR_MS,
    );
    expect(leadOf({ level: "conversation" })).toBe(30 * MINUTE_MS + HOUR_MS);
  });

  /** @scenario "A conversation or batch evaluation's links reach back to the traces it judged" */
  it("reaches back over a batch's source span", () => {
    expect(leadOf({ level: "batch" })).toBe(DAY_MS);
  });
});

describe("resultTracesHrefOf", () => {
  /** @scenario "A conversation or batch evaluation's links reach back to the traces it judged" */
  it("opens exactly the window without a lead, and adds a condition to the group", () => {
    const href = resultTracesHrefOf({
      projectSlug: "acme",
      monitorId: "mon_1",
      start: DAY_MS,
      end: 2 * DAY_MS,
      verdict: "fail",
      condition: "evaluatorLabel:Billing",
    });
    const params = new URLSearchParams(href.split("?")[1]);
    expect(href.startsWith("/acme/traces#all-traces?")).toBe(true);
    expect(params.get("q")).toBe(
      "(evaluator:mon_1 AND evaluatorVerdict:fail AND evaluatorLabel:Billing)",
    );
    expect(params.get("from")).toBe(String(DAY_MS));
    expect(params.get("to")).toBe(String(2 * DAY_MS));
  });

  /** @scenario "A conversation or batch evaluation's links reach back to the traces it judged" */
  it("reaches back in trace time only, keeping the results run inside the window", () => {
    const href = resultTracesHrefOf({
      projectSlug: "acme",
      monitorId: "mon_1",
      start: 2 * DAY_MS,
      end: 3 * DAY_MS,
      verdict: "fail",
      leadMs: DAY_MS,
    });
    const params = new URLSearchParams(href.split("?")[1]);
    expect(params.get("q")).toBe(
      `(evaluator:mon_1 AND evaluatorVerdict:fail AND evaluatorRunAt:>=${2 * DAY_MS} AND evaluatorRunAt:<${3 * DAY_MS})`,
    );
    expect(params.get("from")).toBe(String(DAY_MS));
    expect(params.get("to")).toBe(String(3 * DAY_MS));
  });
});
