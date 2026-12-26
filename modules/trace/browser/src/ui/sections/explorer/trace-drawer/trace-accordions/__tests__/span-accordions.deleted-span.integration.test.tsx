// While a correction is being written, a deleted span opens read-only and as captured.
// @vitest-environment jsdom
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { SpanDetail, SpanTreeNode, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TraceDrawerState } from "../../../../../../behavior/trace-drawer.ts";
import { useTraceEditStore } from "../../../../../../features/trace-drawer/behavior/trace-edit.store.ts";
import { MemoryRouterWrapper } from "../../../hooks/__tests__/memory-router-wrapper.tsx";
import { SpanAccordions } from "../span-accordions.tsx";

const { span, detail } = vi.hoisted(() => {
  const span: SpanTreeNode = {
    spanId: "span-1",
    parentSpanId: null,
    name: "captured name",
    type: "llm",
    startTimeMs: 1_750_000_000_000,
    endTimeMs: 1_750_000_000_500,
    durationMs: 500,
    status: "ok",
    model: "gpt-5-mini",
    cost: null,
  };
  const detail: SpanDetail = {
    spanId: "span-1",
    parentSpanId: null,
    name: "captured name",
    type: "llm",
    startTimeMs: 1_750_000_000_000,
    endTimeMs: 1_750_000_000_500,
    durationMs: 500,
    status: "ok",
    model: "gpt-5-mini",
    input: "captured question",
    output: "captured answer",
    params: { channel: "captured channel" },
    events: [],
  };
  return { span, detail };
});

vi.mock("../../../../../../behavior/trace-drawer.ts", async (importOriginal) => {
  const actual = await importOriginal<{ getTraceDrawer: () => TraceDrawerState }>();
  return {
    ...actual,
    useTraceDrawer: <T,>(selector: (state: TraceDrawerState) => T): T =>
      selector({ ...actual.getTraceDrawer(), isEditing: true }),
  };
});
vi.mock("../../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => true }),
}));
vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj-1", slug: "test-project" },
  }),
}));

vi.mock("../../../../../../features/span/behavior/use-span-detail.ts", () => ({
  useSpanDetail: () => ({
    data: detail,
    isLoading: false,
  }),
  useSpanDetailCanonical: () => ({
    data: detail,
    isLoading: false,
  }),
}));

vi.mock("../../../../../../behavior/explorer/use-trace-edit-overlay.ts", () => ({
  useTraceEditOverlay: () => ({ data: null }),
  useAppliedTraceEditPatch: () => null,
}));

vi.mock("../../annotation-expected-outputs.tsx", () => ({
  AnnotationExpectedOutputs: () => null,
}));

vi.mock("../../../../../../features/trace-drawer/behavior/use-text-translation.ts", () => ({
  useTextTranslation: ({ texts }: { texts: Record<string, string> }) => ({
    displayTexts: texts,
    isActive: false,
    isLoading: false,
    toggle: () => {},
  }),
}));
vi.mock("../../anchored-comments/anchor-comment-button.tsx", () => ({
  AnchorCommentButton: () => null,
}));
vi.mock("../../conversation-view/annotation-popover.tsx", () => ({
  AnnotationPopover: () => null,
}));
vi.mock("../../../hooks/use-trace-resources.ts", () => ({
  useTraceResources: () => ({ bySpanId: {}, isLoading: false }),
}));

vi.mock("../../../../../../features/annotation/behavior/use-anchored-annotations.ts", () => ({
  useAnchoredAnnotations: () => ({
    commentsAt: () => [],
    all: [],
    isLoading: false,
  }),
}));

vi.mock("../../../../../../features/span/behavior/use-span-logs.ts", () => ({
  useSpanLogs: () => ({ logsBySpanId: new Map(), isLoading: false }),
}));

vi.mock("../../../../use-field-redaction.ts", () => ({
  useFieldRedaction: () => ({
    isRedacted: false,
    isLoading: false,
    visibleTo: null,
  }),
}));

const correction = (deletedSpanIds: string[]): TraceEditOverlayPatch => ({
  version: 1,
  spans: [
    {
      spanId: "span-1",
      name: "corrected name",
      input: { type: "text", value: "corrected question" },
      output: { type: "text", value: "corrected answer" },
      params: { channel: "corrected channel" },
    },
  ],
  deletedSpanIds,
});

/** The whole panel as read: its text and what its fields hold. */
function shown(container: HTMLElement): string {
  const fields = [...container.querySelectorAll("input, textarea")];
  return [
    container.textContent,
    ...fields.map((field) => (field as HTMLInputElement | HTMLTextAreaElement).value),
  ].join(" ");
}

function openWhileEditing(patch: TraceEditOverlayPatch) {
  useTraceEditStore.getState().startEditing({ traceId: "trace-1", basePatch: patch });
  return renderWithDesignSystem(
    <MemoryRouterWrapper>
      <SpanAccordions traceId="trace-1" span={span} />
    </MemoryRouterWrapper>,
  );
}

describe("given a corrected span, opened while the correction is being written", () => {
  beforeEach(() => useTraceEditStore.getState().discard());
  afterEach(cleanup);

  describe("when the stored correction deletes it", () => {
    /** @scenario "A deleted span opens as captured while the correction is being written" */
    it("shows the captured values, no corrected one, and nothing to type in", () => {
      const { container } = openWhileEditing(correction(["span-1"]));

      expect(screen.queryByLabelText("Span name")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Span type")).not.toBeInTheDocument();
      expect(shown(container)).toContain("captured question");
      expect(shown(container)).toContain("captured answer");
      expect(shown(container)).toContain("captured channel");
      expect(shown(container)).not.toContain("corrected");
    });

    /** @scenario "A deleted span opens as captured while the correction is being written" */
    it("shows the corrected values again once it is restored", () => {
      const { container } = openWhileEditing(correction(["span-1"]));

      act(() => useTraceEditStore.setState({ restoredSpanIds: ["span-1"] }));

      expect(screen.getByLabelText("Span name")).toHaveValue("corrected name");
      expect(shown(container)).toContain("corrected channel");
    });
  });

  describe("when the reviewer deletes it in this session", () => {
    /** @scenario "A deleted span opens as captured while the correction is being written" */
    it("stops showing the corrected values", () => {
      const { container } = openWhileEditing(correction([]));
      expect(shown(container)).toContain("corrected channel");

      act(() => useTraceEditStore.setState({ deletedSpanIds: ["span-1"] }));

      expect(shown(container)).not.toContain("corrected");
    });
  });
});
