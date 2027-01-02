/**
 * @vitest-environment jsdom
 *
 * The Trace Explorer borrowed by another page to pick traces: over the real store and table, with
 * the list read standing in for the server.
 * @see modules/trace/specs/trace-picker.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { PickedTrace } from "@langwatch/trace-client";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { useExplorerStore } from "../../../../behavior/explorer.store.ts";
import type { TraceListItem } from "../../../../behavior/explorer/types/trace.ts";
import { useUIStore } from "../../../../behavior/ui.store.ts";
import { TracePicker } from "../trace-picker.tsx";
import { buildTracePlaceholderRows } from "../trace-table/skeleton-placeholders.ts";

const list = vi.hoisted(() => ({
  /** What each search finds. */
  found: {} as Record<string, unknown[]>,
  isSamplePreview: false,
  openTrace: vi.fn(),
}));

vi.mock("../../../../features/explorer/behavior/use-trace-list-query.ts", async () => {
  const { useExplorerStore: store } = await import("../../../../behavior/explorer.store.ts");
  const none: unknown[] = [];
  return {
    useTraceListQuery: () => {
      const data = list.found[store((s) => s.queryText)] ?? none;
      return {
        data,
        totalHits: data.length,
        nextCursor: null,
        isLoading: false,
        isFetching: false,
        isPlaceholderData: false,
        isFetched: true,
        isError: false,
        error: null,
        isSamplePreview: list.isSamplePreview,
      };
    },
  };
});
vi.mock("../../../../features/explorer/behavior/use-explorer-counts.ts", () => ({
  useExplorerCounts: () => ({ totalHits: 3 }),
}));
vi.mock("../../../../features/explorer/behavior/use-session-groups.ts", () => ({
  useSessionGroups: () => ({ groups: [], totalHits: 0, nextCursor: null }),
  SESSIONS_MAX_PAGE_SIZE: 100,
}));
/** Every read still on its way, for the parts of the table these tests say nothing about. */
vi.mock("../../../../behavior/trace-api.ts", () => {
  const ends: Record<string, () => unknown> = {
    useQuery: () => ({ data: undefined, isLoading: true }),
    useMutation: () => ({ mutate: vi.fn(), isPending: false }),
    useQueries: () => [],
    useUtils: () => ({}),
  };
  const answersNothing = (): unknown =>
    new Proxy({}, { get: (_, name) => ends[String(name)] ?? answersNothing() });
  return { api: answersNothing() };
});
vi.mock("../../../../behavior/reads/use-project-reads.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePromptsForProject: () => ({ data: undefined, isLoading: true }),
}));
vi.mock("../../../../behavior/trace-drawer.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceDrawer: () => false,
}));
vi.mock("../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => true }),
}));
vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ closeDrawer: vi.fn(), currentDrawer: null, openDrawer: vi.fn() }),
  useDrawerParams: () => ({}),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "acme" } }),
}));
vi.mock("../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "acme" } }),
}));
vi.mock("../../../../features/trace-drawer/behavior/use-open-trace-drawer.ts", () => ({
  useOpenTraceDrawer: () => list.openTrace,
}));
vi.mock("../../../../features/instant-eval/behavior/use-evaluator-options.ts", () => ({
  useEvaluatorOptions: () => ({ options: [], nameByKey: new Map() }),
}));
vi.mock("../../../../features/instant-eval/behavior/use-has-pending-negated-eval.ts", () => ({
  useHasPendingNegatedEval: () => false,
}));
vi.mock("../../../../features/instant-eval/behavior/use-instant-eval-run-watch.ts", () => ({
  useInstantEvalRunWatch: () => undefined,
}));
vi.mock("../../../../features/explorer/behavior/use-trace-new-count.ts", () => ({
  useTraceNewCount: () => ({ count: 0, acknowledge: vi.fn() }),
}));
vi.mock("../trace-table/column-education-dialog.tsx", () => ({
  ColumnEducationDialog: () => null,
}));
vi.mock("../traces-page/refresh-progress-bar.tsx", () => ({ RefreshProgressBar: () => null }));
vi.mock("../traces-page/explorer-langy-actions.tsx", () => ({ ExplorerLangyActions: () => null }));
vi.mock("../instant-eval-progress-banner.tsx", () => ({ InstantEvalProgressBanner: () => null }));
vi.mock("../filter-sidebar/filter-sidebar.tsx", () => ({
  FilterSidebar: () => <div data-testid="filter-sidebar" />,
}));
vi.mock("../search-bar/search-bar.tsx", async () => {
  const { useExplorerStore: store } = await import("../../../../behavior/explorer.store.ts");
  return {
    SearchBar: () => (
      <input
        aria-label="Search"
        onChange={(event) => store.getState().applyQueryText(event.target.value)}
      />
    ),
  };
});

function trace(traceId: string, over: Partial<TraceListItem> = {}): TraceListItem {
  const [placeholder] = buildTracePlaceholderRows(1);
  if (!placeholder) throw new Error("no placeholder row built");
  return {
    ...placeholder,
    traceId,
    name: `${traceId} agent`,
    status: "ok",
    timestamp: 1_000,
    input: `${traceId} asks`,
    output: `${traceId} answers`,
    ...over,
  };
}

const BOX_PROPERTIES = ["offsetHeight", "offsetWidth"] as const;
const user = () => userEvent.setup({ pointerEventsCheck: 0 });
/** A trace's first table line, as a reader presses it. */
const row = (traceId: string) =>
  waitFor(() => {
    const line = document.querySelector(`[data-trace-id="${traceId}"] tr`);
    if (!line) throw new Error(`no row for ${traceId}`);
    return line;
  });
const use = () => screen.getByRole("button", { name: /Use to test the evaluator/ });

function openPicker({ max = 50, picked = [] as PickedTrace[] } = {}) {
  const onPick = vi.fn();
  const view = renderWithDesignSystem(
    <TracePicker
      title="Trace Explorer"
      instruction="Select the traces you want to use for testing"
      actionLabel="Use to test the evaluator"
      max={max}
      picked={picked}
      onPick={onPick}
      onClose={vi.fn()}
    />,
  );
  return { onPick, ...view };
}

beforeEach(() => {
  useExplorerStore.getState().clearAll();
  useExplorerStore.getState().clearSelection();
  useUIStore.setState({ sidebarCollapsed: false });
  list.openTrace.mockClear();
  list.isSamplePreview = false;
  list.found = {
    "": [trace("first", { conversationId: "talk_1" }), trace("second"), trace("third")],
    refund: [trace("refunded", { timestamp: 9_000 })],
  };
  // jsdom measures every element as zero, which windows the virtualised table down to no rows.
  for (const property of BOX_PROPERTIES) {
    Object.defineProperty(HTMLElement.prototype, property, {
      configurable: true,
      get: () => (property === "offsetHeight" ? 800 : 1200),
    });
  }
});

afterEach(() => {
  cleanup();
  for (const property of BOX_PROPERTIES) Reflect.deleteProperty(HTMLElement.prototype, property);
});

describe("given a page that opens the trace picker", () => {
  /** @scenario "The picker is the Trace Explorer without what does not pick" */
  it("shows the search, filters, time range and table, and nothing that leads elsewhere", async () => {
    openPicker();
    expect(await row("first")).toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Select the traces you want to use for testing");
    expect(within(dialog).getByLabelText("Search")).toBeInTheDocument();
    expect(within(dialog).getByTestId("filter-sidebar")).toBeInTheDocument();
    expect(within(dialog).getByRole("table")).toBeInTheDocument();
    for (const other of [/export/i, /automat/i, /group by/i, /new view/i, /map/i]) {
      expect(within(dialog).queryByRole("button", { name: other })).toBeNull();
    }
  });

  /** @scenario "Nothing can be used before a trace is selected" */
  it("turns its button on once a trace is selected", async () => {
    openPicker();
    await row("first");
    expect(use()).toBeDisabled();
    expect(screen.getByText(/Nothing selected yet/)).toBeInTheDocument();
    await user().click(await row("first"));
    expect(use()).toBeEnabled();
    expect(screen.getByTestId("trace-picker-count")).toHaveTextContent("1 trace selected");
  });

  /** @scenario "Sample traces cannot be picked" */
  it("keeps its button off over sample traces", async () => {
    list.isSamplePreview = true;
    openPicker();
    await user().click(await row("first"));
    expect(use()).toBeDisabled();
  });

  /** @scenario "A press on a row selects it" */
  it("selects a row on a press and takes it out on the next, and opens no trace", async () => {
    const { onPick } = openPicker();
    await user().click(await row("first"));
    await user().click(await row("second"));
    await user().click(await row("first"));
    await user().click(use());
    expect(onPick.mock.calls[0]?.[0]).toEqual([{ traceId: "second", occurredAtMs: 1_000 }]);
    expect(list.openTrace).not.toHaveBeenCalled();
  });

  /** @scenario "Escape keeps the window and what was selected" */
  it("stays open on Escape in its search, with the traces selected", async () => {
    openPicker();
    await user().click(await row("first"));
    await user().type(screen.getByLabelText("Search"), "{Escape}");
    expect(screen.getByTestId("trace-picker-count")).toHaveTextContent("1 trace selected");
  });

  /** @scenario "Traces found with different searches are picked together" */
  it("hands over traces of two searches, each with its time and conversation", async () => {
    const { onPick } = openPicker();
    await user().click(await row("first"));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "refund" } });
    await user().click(await row("refunded"));
    await user().click(use());
    expect(onPick.mock.calls[0]?.[0]).toEqual([
      { traceId: "first", occurredAtMs: 1_000, conversationId: "talk_1" },
      { traceId: "refunded", occurredAtMs: 9_000 },
    ]);
  });

  /** @scenario "More traces than the page can use are refused before they are handed over" */
  it("turns its button off past what the page can use", async () => {
    openPicker({ max: 2 });
    for (const name of ["first", "second"]) await user().click(await row(name));
    expect(use()).toBeEnabled();
    await user().click(await row("third"));
    expect(use()).toBeDisabled();
    expect(screen.getByTestId("trace-picker-count")).toHaveTextContent(
      "3 traces selected, 2 at most",
    );
  });

  /** @scenario "The traces picked before open selected" */
  it("opens with the traces the page holds, listed or not", async () => {
    const picked = [{ traceId: "older", occurredAtMs: 5 }];
    const { onPick } = openPicker({ picked });
    expect(await screen.findByTestId("trace-picker-count")).toHaveTextContent("1 trace selected");
    await user().click(use());
    expect(onPick).toHaveBeenCalledWith(picked);
  });

  /** @scenario "The Trace Explorer is left as the reader had it" */
  it("opens on every trace, and puts the Explorer's search and selection back", async () => {
    useExplorerStore.getState().setProject("proj-1");
    useExplorerStore.getState().applyQueryText("refund");
    useExplorerStore.setState({
      selection: { mode: "explicit", traceIds: new Set(["kept"]) },
    });
    const before = useExplorerStore.getState();
    const { unmount } = openPicker();
    await user().click(await row("first"));
    expect(useExplorerStore.getState().queryText).toBe("");

    unmount();
    const after = useExplorerStore.getState();
    expect(after.queryText).toBe("refund");
    expect(after.activeLensId).toBe(before.activeLensId);
    expect([...after.selection.traceIds]).toEqual(["kept"]);
  });

  /** @scenario "The Trace Explorer is left as the reader had it" */
  it("leaves the Explorer's filters open when they were closed in the picker", async () => {
    useUIStore.getState().setSidebarCollapsed(false);
    const { unmount } = openPicker();
    await row("first");
    act(() => useUIStore.getState().toggleSidebar());
    expect(useUIStore.getState().sidebarCollapsed).toBe(true);

    unmount();
    expect(useUIStore.getState().sidebarCollapsed).toBe(false);
    expect(localStorage.getItem("langwatch:traces-v2:ui")).toContain('"sidebarCollapsed":false');
  });

  /** @scenario "The picker shows no content the Explorer hides from this reader" */
  it("lists a trace whose text is hidden without it, and hands over no text", async () => {
    list.found[""] = [
      trace("secret", { input: null, output: null, inputRedacted: true, outputRedacted: true }),
      trace("open"),
    ];
    const { onPick } = openPicker();
    await user().click(await row("secret"));
    await user().click(await row("open"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("open asks");
    expect(dialog).not.toHaveTextContent("No input recorded");
    await user().click(use());
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(JSON.stringify(onPick.mock.calls[0])).not.toContain("asks");
  });
});
