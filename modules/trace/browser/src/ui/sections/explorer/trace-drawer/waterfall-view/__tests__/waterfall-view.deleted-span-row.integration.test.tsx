// While a correction is being written, a deleted span's row reads as captured.
// @vitest-environment jsdom
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { SpanTreeNode, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { act, cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TraceDrawerState } from "../../../../../../behavior/trace-drawer.ts";
import { useTraceEditStore } from "../../../../../../features/trace-drawer/behavior/trace-edit.store.ts";

const mocks = vi.hoisted(() => ({ comments: [] as unknown[] }));

vi.mock("../../../../../../behavior/trace-drawer.ts", async (importOriginal) => {
  const actual = await importOriginal<{ getTraceDrawer: () => TraceDrawerState }>();
  return {
    ...actual,
    useTraceDrawer: <T,>(selector: (state: TraceDrawerState) => T): T =>
      selector({ ...actual.getTraceDrawer(), isEditing: true }),
  };
});
vi.mock("../../../../../../behavior/explorer/use-trace-edit-overlay.ts", () => ({
  useTraceEditOverlay: () => ({ data: undefined }),
  useAppliedTraceEditPatch: () => null,
}));
vi.mock("../../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => true }),
}));
vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project-1" },
  }),
}));

vi.mock("../../../../../../behavior/auth-session.ts", () => ({
  useRequiredSession: () => ({ data: { user: { id: "user-1" } } }),
}));

vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: vi.fn() } }));

vi.mock("../../../../me/use-personal-feature-gate.ts", () => ({
  usePersonalFeatureGate: () => ({
    requestEnable: async () => true,
    dialogState: {},
  }),
}));

vi.mock("../../../../me/personal-feature-gate-dialog.tsx", () => ({
  PersonalFeatureGateDialog: () => null,
}));

vi.mock("../../../../../../features/annotation/behavior/use-anchored-annotations.ts", () => ({
  useAnchoredAnnotations: () => ({
    commentsAt: () => [],
    all: mocks.comments,
    isLoading: false,
  }),
}));

vi.mock("../../../../../../behavior/explorer/use-trace-query-args.ts", () => ({
  useTraceQueryArgs: () => ({ traceId: "trace-1" }),
}));

vi.mock("../../../../../../features/span/behavior/use-span-langwatch-signals.ts", () => ({
  useSpanLangwatchSignals: () => ({
    signalsBySpanId: new Map(),
    isFetched: true,
  }),
}));

vi.mock("../../../../../../features/span/behavior/use-span-logs.ts", () => ({
  useSpanLogs: () => ({ logsBySpanId: new Map(), isLoading: false }),
}));

vi.mock("../../../../../../behavior/trace-api.ts", () => ({
  api: {
    useQueries: () => [{ data: [], isLoading: false, isError: false }],
    useUtils: () => ({
      annotation: {
        getByTraceId: { invalidate: vi.fn() },
        getByTraceIds: { invalidate: vi.fn() },
      },
      traceEditOverlay: { getByTraceId: { invalidate: vi.fn() } },
    }),
    annotation: {
      getByTraceId: { useQuery: () => ({ data: [] }) },
      create: { useMutation: () => ({ mutate: vi.fn() }) },
      updateByTraceId: { useMutation: () => ({ mutate: vi.fn() }) },
      deleteById: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    annotationScore: {
      getAllActive: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

import { WaterfallView } from "../waterfall-view.tsx";

function span(over: Partial<SpanTreeNode> & Pick<SpanTreeNode, "spanId">): SpanTreeNode {
  return {
    parentSpanId: null,
    name: "step",
    type: "span",
    startTimeMs: 0,
    endTimeMs: 10,
    durationMs: 10,
    status: "ok",
    model: null,
    ...over,
  };
}

const SPANS = [
  span({ spanId: "root", name: "handler" }),
  span({ spanId: "span-1", parentSpanId: "root", name: "captured name" }),
];

/** A stored correction that renames the span and deletes it. */
const RENAMED_AND_DELETED: TraceEditOverlayPatch = {
  version: 1,
  spans: [{ spanId: "span-1", name: "corrected name" }],
  deletedSpanIds: ["span-1"],
};

function openWhileEditing() {
  useTraceEditStore.getState().startEditing({ traceId: "trace-1", basePatch: RENAMED_AND_DELETED });
  return renderWithDesignSystem(
    <WaterfallView
      spans={SPANS}
      selectedSpanId={null}
      onSelectSpan={vi.fn()}
      onClearSpan={vi.fn()}
    />,
  );
}

beforeEach(() => {
  useTraceEditStore.getState().discard();
  Element.prototype.scrollTo = vi.fn();
  for (const [key, value] of [
    ["offsetHeight", 400],
    ["offsetWidth", 800],
    ["clientHeight", 400],
    ["scrollHeight", 2000],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value });
  }
});

afterEach(cleanup);

describe("given a stored correction that renames a span and deletes it", () => {
  describe("when edit mode opens on it", () => {
    /** @scenario "Nothing of a deleted span's correction shows while it is deleted" */
    it("lists the row under its captured name, with no Edited mark", () => {
      openWhileEditing();

      expect(screen.getAllByText("captured name").length).toBeGreaterThan(0);
      expect(screen.queryAllByText("corrected name")).toHaveLength(0);
      expect(screen.queryAllByText("Edited")).toHaveLength(0);
    });
  });

  describe("when the span is restored", () => {
    /** @scenario "Nothing of a deleted span's correction shows while it is deleted" */
    it("lists the row under its corrected name, marked Edited", () => {
      openWhileEditing();

      act(() => useTraceEditStore.setState({ restoredSpanIds: ["span-1"] }));

      expect(screen.getAllByText("corrected name").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Edited").length).toBeGreaterThan(0);
    });
  });
});
