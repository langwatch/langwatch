/**
 * A trace's events under rules on the attributes they were stored under.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Event, Protections, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { attachProtectedEvents } from "../../features/legacy/rules/legacy-trace-page-attachments.rules.ts";
import { applyTraceProtections } from "../../features/read/rules/trace-read-redaction.rules.ts";

const PLACEHOLDER = "[REDACTED] (visible to Admins)";

const event: Event = {
  event_id: "event-1",
  event_type: "order_feedback",
  project_id: "project-1",
  trace_id: "trace-1",
  metrics: { score: 4, vote: 1 },
  event_details: { feedback: "late", team: "north" },
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
};
const trace: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {},
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [],
};

function viewerWithout(patterns: string[], overrides: Partial<Protections> = {}): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
    ...overrides,
  };
}

/** The event of one full trace. */
const readOne = (protections: Protections): Event | undefined =>
  applyTraceProtections({ ...trace, events: [event] }, protections).events?.[0];

/** The same event on a page of traces. */
function readPage(protections: Protections): Event | undefined {
  const page = [{ ...trace }];
  attachProtectedEvents({ traces: page, events: new Map([["trace-1", [event]]]), protections });
  return page[0]?.events?.[0];
}

describe.each([
  ["one full trace", readOne],
  ["a page of traces", readPage],
])("given the events of %s", (_read, read) => {
  /** @scenario "An attribute rule applies to a trace's events" */
  it("hides the one detail a rule names and keeps the rest", () => {
    expect(read(viewerWithout(["event.details.feedback"]))).toEqual({
      ...event,
      event_details: { feedback: PLACEHOLDER, team: "north" },
    });
  });

  /** @scenario "An attribute rule applies to a trace's events" */
  it("leaves out the one metric a rule names and keeps the rest", () => {
    expect(read(viewerWithout(["event.metrics.score"]))).toEqual({
      ...event,
      metrics: { vote: 1 },
    });
  });

  /** @scenario "An attribute rule applies to a trace's events" */
  it.each(["event.details", "event.details.*"])("hides every detail under %s", (pattern) => {
    expect(read(viewerWithout([pattern]))).toEqual({
      ...event,
      event_details: { feedback: PLACEHOLDER, team: PLACEHOLDER },
    });
  });

  /** @scenario "An attribute rule applies to a trace's events" */
  it("hides the type a rule names", () => {
    expect(read(viewerWithout(["event.type"]))).toEqual({ ...event, event_type: PLACEHOLDER });
  });

  /** @scenario "An attribute rule applies to a trace's events" */
  it("applies the rule for a viewer who cannot see captured input or tool calls", () => {
    const hidden = { canSee: false, restrictVisibleTo: null };
    const visible = { canSee: true, restrictVisibleTo: null };
    const noInput = viewerWithout(["event.metrics.score"], { canSeeCapturedInput: false });
    const noTools = viewerWithout(["event.metrics.vote", "event.details.feedback"], {
      contentCategories: { input: visible, output: visible, system: visible, tools: hidden },
    });

    expect(read(noInput)?.metrics).toEqual({ vote: 1 });
    expect(read(noTools)?.metrics).toEqual({});
    expect(read(noTools)?.event_details.feedback).toBe(PLACEHOLDER);
  });

  /** @scenario "An attribute rule applies to a trace's events" */
  it("reads as captured under no rule, or a rule on the bare name", () => {
    expect(read(viewerWithout([]))).toEqual(event);
    expect(read(viewerWithout(["feedback", "score"]))).toEqual(event);
  });
});
