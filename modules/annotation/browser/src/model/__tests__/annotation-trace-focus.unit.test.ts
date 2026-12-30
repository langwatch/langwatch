/**
 * Where a row's note is read in the trace drawer. Spec:
 * modules/annotation/specs/annotations-list-export-and-focus.feature.
 */

import { describe, expect, it } from "vitest";

import { annotationScenarioAsk, SCENARIO_ASK_MAX_TRACES } from "../annotation-scenario-ask.ts";
import { annotationTraceFocus } from "../annotation-trace-focus.ts";
import { annotationViewCopy } from "../annotation-view.ts";

const note = ({
  anchorKind = null,
  anchorId = null,
  anchorPath = null,
  createdAt = "2026-08-01T10:00:00Z",
}: {
  anchorKind?: string | null;
  anchorId?: string | null;
  anchorPath?: string | null;
  createdAt?: string;
}) => ({ anchorKind, anchorId, anchorPath, createdAt });

describe("given a row's annotations", () => {
  describe("when the newest is anchored to a span", () => {
    /** @scenario A note on a span opens the trace view on that span */
    it("opens the trace view on that span", () => {
      expect(
        annotationTraceFocus({
          traceId: "trace-1",
          annotations: [
            note({ createdAt: "2026-08-01T10:00:00Z" }),
            note({ anchorKind: "span", anchorId: "span-9", createdAt: "2026-08-02T10:00:00Z" }),
          ],
          traceMetadata: { thread_id: "thread-1" },
        }),
      ).toEqual({ mode: "trace", spanId: "span-9" });
    });

    /** @scenario A note on a span opens the trace view on that span */
    it("opens on the span of a field anchored inside it", () => {
      expect(
        annotationTraceFocus({
          traceId: "trace-1",
          annotations: [note({ anchorKind: "field", anchorId: "span-3", anchorPath: "output" })],
        }),
      ).toEqual({ mode: "trace", spanId: "span-3" });
    });
  });

  describe("when the newest is anchored to the trace's own field", () => {
    /** @scenario A note on the trace's own field opens the trace view */
    it("opens the trace view with no span", () => {
      expect(
        annotationTraceFocus({
          traceId: "trace-1",
          annotations: [note({ anchorKind: "field", anchorId: "trace-1", anchorPath: "output" })],
          traceMetadata: { thread_id: "thread-1" },
        }),
      ).toEqual({ mode: "trace" });
    });
  });

  describe("when the note is on the whole turn", () => {
    /** @scenario A note on a conversation turn opens the conversation */
    it("opens the conversation when the trace belongs to one", () => {
      expect(
        annotationTraceFocus({
          traceId: "trace-1",
          annotations: [note({})],
          traceMetadata: { thread_id: "thread-1" },
        }),
      ).toEqual({ mode: "conversation" });
    });

    /** @scenario A note on a conversation turn opens the conversation */
    it("opens the conversation for a note on one message", () => {
      expect(
        annotationTraceFocus({
          traceId: "trace-1",
          annotations: [note({ anchorKind: "message", anchorId: "msg-1" })],
          traceMetadata: { thread_id: "thread-1" },
        }),
      ).toEqual({ mode: "conversation" });
    });

    /** @scenario A note on a trace outside any conversation opens the trace view */
    it("opens the trace view when the trace belongs to no conversation", () => {
      expect(
        annotationTraceFocus({ traceId: "trace-1", annotations: [note({})], traceMetadata: {} }),
      ).toEqual({ mode: "trace" });
    });
  });

  it("leaves the drawer's own choice to a row with no note", () => {
    expect(annotationTraceFocus({ traceId: "trace-1", annotations: [] })).toEqual({});
  });
});

describe("given the inbox and all items views", () => {
  /** @scenario The inbox empty state says what it lists and points to All items */
  it("says what the inbox lists and where direct notes are", () => {
    const inbox = annotationViewCopy("inbox");
    expect(inbox.noDataDescription).toContain("pending items queued to you");
    expect(inbox.noDataDescription).toContain("All items");
    expect(inbox.pointsToAllItems).toBe(true);
    expect(annotationViewCopy("all").heading).toBe("All items");
    expect(annotationViewCopy("all").pointsToAllItems).toBe(false);
  });
});

describe("given the question for Langy", () => {
  /** @scenario Create scenario asks Langy with the annotated traces attached */
  it("names these annotations and attaches each trace up to the cap", () => {
    const traceIds = Array.from({ length: SCENARIO_ASK_MAX_TRACES + 2 }, (_, i) => `trace-${i}`);
    const ask = annotationScenarioAsk({ traceIds });

    expect(ask.question).toContain("these annotations");
    expect(ask.question).toContain(`${traceIds.length} annotated traces`);
    expect(ask.context).toHaveLength(SCENARIO_ASK_MAX_TRACES);
    expect(ask.context[0]).toEqual({ kind: "trace", ref: "trace-0", label: "Trace trace-0" });
    expect(ask.question).toContain(
      `The first ${SCENARIO_ASK_MAX_TRACES} are attached; read the rest from the annotations list.`,
    );
  });

  it("says nothing about the rest when every trace fits", () => {
    const ask = annotationScenarioAsk({ traceIds: ["trace-a", "trace-b"] });

    expect(ask.context).toHaveLength(2);
    expect(ask.question).not.toContain("read the rest");
  });
});
