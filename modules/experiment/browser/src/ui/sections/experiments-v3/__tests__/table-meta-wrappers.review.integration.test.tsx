/**
 * Rating a cell while a review filter is on, through the wrapper the table renders cells with.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { httpLink } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { experimentApi } from "../../../../behavior/experiment-api.ts";
import { ReviewHost } from "../../../../behavior/experiments-v3/__tests__/review-host.test-helpers.tsx";
import { useEvaluationsV3Store } from "../../../../behavior/experiments-v3/use-evaluations-v3-store.ts";
import {
  ResultsViewContext,
  useResultsView,
} from "../../../../behavior/experiments-v3/use-results-view.ts";
import { ResultFeedbackScope } from "../../../../behavior/result-feedback-scope.tsx";
import { DEFAULT_RESULTS_VIEW } from "../../../../model/experiments-v3/results-view.ts";
import type { EvaluationResults, TableMeta } from "../../../../model/experiments-v3/types.ts";
import { TargetCellFromMeta } from "../table-meta-wrappers.tsx";

// The drawer reads a router this package does not depend on: its edge is the one stand-in.
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer: vi.fn() }),
  setFlowCallbacks: vi.fn(),
}));

const TRPC_URL = "http://ui.test/api/trpc";
const target = { id: "a", type: "prompt" as const, inputs: [], outputs: [], mappings: {} };
const results: EvaluationResults = {
  status: "idle",
  runId: "run-1",
  targetOutputs: { a: ["one", "two"] },
  targetMetadata: { a: [{ traceId: "a-0" }, { traceId: "a-1" }] },
  errors: {},
  evaluatorResults: {},
};

const renderBoard = (client: ReturnType<typeof experimentApi.createClient>) =>
  renderWithDesignSystem(
    <ReviewHost>
      <experimentApi.Provider client={client} queryClient={new QueryClient()}>
        <ResultFeedbackScope projectId="p" experimentId="x" runId="run-1" storedOnly={false}>
          <Board />
        </ResultFeedbackScope>
      </experimentApi.Provider>
    </ReviewHost>,
  );

function Board() {
  const api = useResultsView({
    targets: [target],
    evaluators: [],
    results,
    rowCount: 2,
    displayRowCount: 3,
    activeDatasetId: "d",
    execute: async () => undefined,
    isExecutionRunning: false,
  });
  const tableMeta: TableMeta = {
    targets: [target],
    targetsMap: new Map([["a", target]]),
    evaluatorsMap: new Map(),
    openTargetEditor: () => undefined,
    handleDuplicateTarget: () => undefined,
    handleSwitchTarget: () => undefined,
    handleRemoveTarget: () => undefined,
    handleAddEvaluator: () => undefined,
    selectedRows: new Set(),
    allSelected: false,
    someSelected: false,
    rowCount: 2,
    toggleRowSelection: () => undefined,
    selectAllRows: () => undefined,
    clearRowSelection: () => undefined,
  };
  return (
    <ResultsViewContext.Provider value={api}>
      <button
        type="button"
        onClick={() => api.setView({ ...DEFAULT_RESULTS_VIEW, review: "unreviewed" })}
      >
        not reviewed
      </button>
      <button type="button" onClick={() => api.setView({ ...DEFAULT_RESULTS_VIEW, review: "bad" })}>
        marked bad
      </button>
      <output data-testid="rows">{api.visibleRows.filter((row) => row < 2).join(",")}</output>
      <TargetCellFromMeta
        targetId="a"
        rowIndex={0}
        tableMeta={tableMeta}
        data={{ output: "one", evaluators: {}, traceId: "a-0" }}
      />
    </ResultsViewContext.Provider>
  );
}

describe("A cell rated while a review filter is on", () => {
  beforeEach(() => {
    useEvaluationsV3Store.getState().reset();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
  });
  afterEach(cleanup);

  /** @scenario "Rating a row while not reviewed is on keeps the row until the filter changes" */
  it("keeps its row shown after the thumb, though it is reviewed now", async () => {
    const user = userEvent.setup();
    const saved: unknown[] = [];
    const fetch: typeof globalThis.fetch = async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request));
      if (url.pathname.endsWith("listResultFeedback")) {
        return Response.json({ result: { data: { entries: saved, isTruncated: false } } });
      }
      const input = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        rowIndex: number;
      };
      const entry = {
        id: "fb-1",
        rowIndex: input.rowIndex,
        targetId: "a",
        traceId: "a-0",
        runId: "run-1",
        verdict: "up",
        comment: null,
        author: { id: "me", name: "Me" },
        createdAt: 1,
        updatedAt: 1,
        isStoredInRun: true,
        isOwn: true,
      };
      saved.push(entry);
      return Response.json({ result: { data: entry } });
    };
    const client = experimentApi.createClient({ links: [httpLink({ url: TRPC_URL, fetch })] });
    renderBoard(client);
    await user.click(screen.getByText("not reviewed"));
    expect(screen.getByTestId("rows")).toHaveTextContent("0,1");

    await user.click(screen.getByTestId("feedback-up-a"));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(screen.getByTestId("rows")).toHaveTextContent("0,1");
    await user.click(screen.getByText("not reviewed"));
    expect(screen.getByTestId("rows")).toHaveTextContent("1");
    expect(screen.getByTestId("rows")).not.toHaveTextContent("0");
  });
  /** @scenario "Taking back a verdict while a review is on keeps the row until the filter changes" */
  it("keeps its row shown after the person takes their verdict back", async () => {
    const user = userEvent.setup();
    let saved: unknown[] = [
      {
        id: "fb-1",
        rowIndex: 0,
        targetId: "a",
        traceId: "a-0",
        runId: "run-1",
        verdict: "down",
        comment: null,
        author: { id: "me", name: "Me" },
        createdAt: 1,
        updatedAt: 1,
        isStoredInRun: true,
        isOwn: true,
      },
    ];
    const removed: string[] = [];
    const fetch: typeof globalThis.fetch = async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request));
      if (url.pathname.endsWith("listResultFeedback")) {
        return Response.json({ result: { data: { entries: saved, isTruncated: false } } });
      }
      const input = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { id: string };
      removed.push(input.id);
      saved = [];
      return Response.json({ result: { data: { id: input.id } } });
    };
    const client = experimentApi.createClient({ links: [httpLink({ url: TRPC_URL, fetch })] });
    renderBoard(client);
    await waitFor(() =>
      expect(screen.getByTestId("feedback-down-a")).toHaveAttribute("aria-pressed", "true"),
    );
    await user.click(screen.getByText("marked bad"));
    expect(screen.getByTestId("rows")).toHaveTextContent("0");

    await user.click(screen.getByTestId("feedback-down-a"));
    await user.click(await screen.findByRole("button", { name: "Remove" }));

    await waitFor(() => expect(removed).toEqual(["fb-1"]));
    expect(screen.getByTestId("rows")).toHaveTextContent("0");
    await user.click(screen.getByText("marked bad"));
    expect(screen.getByTestId("rows")).toBeEmptyDOMElement();
  });
});
