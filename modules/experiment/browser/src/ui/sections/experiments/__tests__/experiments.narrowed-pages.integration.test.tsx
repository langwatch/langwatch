/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { WORKFLOW_HOST_SLICE, type WorkflowHostSlice } from "@langwatch/workflow-contract";
import * as react from "@tanstack/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rows: [] as { id: string; name: string }[],
  client: undefined as QueryClient | undefined,
  /** The offsets of every list read, in the order they started. */
  offsets: [] as number[],
  inFlight: 0,
  widest: 0,
  /** Holds the read of one offset on the wire until released. */
  holdOffset: undefined as { offset: number; until: Promise<void> } | undefined,
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: {}, pathname: "", isReady: true, push: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project_1", slug: "proj" } }),
}));
vi.mock("../../../../behavior/experiments/use-copy-experiment.ts", () => ({
  useCopyExperiment: () => ({ copyExperimentTo: vi.fn(), isCopying: false }),
}));
vi.mock("../../../../behavior/experiments/use-create-experiment.ts", () => ({
  useCreateExperiment: () => ({ createNewExperiment: vi.fn(), isCreating: false }),
}));
async function readPage(input: { pageOffset?: number; pageSize?: number }) {
  const offset = input.pageOffset ?? 0;
  db.offsets.push(offset);
  db.inFlight += 1;
  db.widest = Math.max(db.widest, db.inFlight);
  if (db.holdOffset?.offset === offset) await db.holdOffset.until;
  await Promise.resolve();
  db.inFlight -= 1;
  const size = input.pageSize ?? 25;
  return {
    experiments: db.rows.slice(offset, offset + size).map((row) => ({
      ...row,
      slug: row.id,
      type: "BATCH_EVALUATION_V2",
      createdAt: new Date(),
      archivedAt: null,
      projectId: "project_1",
      updatedAt: Date.now(),
      workflowId: null,
      workbenchState: null,
      runsSummary: { count: 0, latestRun: { timestamps: { createdAt: 0, updatedAt: 0 } } },
    })),
    totalHits: db.rows.length,
  };
}

vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({
      experiments: {
        getAllForEvaluationsList: {
          invalidate: vi.fn(),
          setQueriesData: vi.fn(),
          fetch: (input: { pageOffset?: number; pageSize?: number }) => readPage(input),
        },
        getExperimentBatchEvaluationRuns: { invalidate: vi.fn(), fetch: () => Promise.resolve() },
      },
    }),
    experiments: {
      getAllForEvaluationsList: {
        useQuery: (
          input: { pageOffset?: number; pageSize?: number },
          options: Record<string, unknown>,
        ) =>
          react.useQuery({
            ...options,
            queryKey: ["list", input],
            queryFn: () => readPage(input),
          }),
      },
      getExperimentBatchEvaluationRuns: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
      },
      getExperimentBatchEvaluationRun: {
        useQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
      },
      getEvaluationsV3BySlug: { useQuery: () => ({ data: undefined }) },
      deleteExperiment: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
  },
}));

import ExperimentsPage from "../experiments.screen.tsx";

function publishWorkflowHost() {
  const nothing = () => void 0;
  defineSlice<WorkflowHostSlice>({
    name: WORKFLOW_HOST_SLICE,
    create: () => ({
      scope: () => ({ projectId: "project_1", projectSlug: "proj" }),
      hasPermission: () => true,
      copyTargets: () => [],
      route: () => ({ params: {}, query: {} }),
      setQuery: nothing,
      navigate: nothing,
      back: nothing,
      succeeded: nothing,
      warned: nothing,
      informed: nothing,
      failed: nothing,
    }),
  });
}

function Shell() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button onClick={() => setShown((current) => !current)}>leave</button>
      {shown && <ExperimentsPage />}
    </>
  );
}

beforeEach(() => {
  db.offsets = [];
  db.inFlight = 0;
  db.widest = 0;
  db.holdOffset = undefined;
  db.rows = [];
  publishWorkflowHost();
});
afterEach(cleanup);

const fill = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `e${index}`, name: `Tickets ${index}` }));

async function search() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 300_000 } } });
  db.client = client;
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderWithDesignSystem(
    <QueryClientProvider client={client}>
      <Shell />
    </QueryClientProvider>,
  );
  await user.type(await screen.findByRole("searchbox", { name: "Search experiments" }), "tickets");
  return user;
}

describe("given a search over more experiments than one page", () => {
  /** @scenario A search reads the list in bounded pages, one after the other */
  it("reads them 100 at a time, one page after the other, up to 1,000", async () => {
    db.rows = fill(1_500);
    await search();
    await screen.findByText(/Showing the first 1,000 of 1,500 experiments/);
    expect(db.offsets.filter((offset) => offset > 0)).toEqual([
      100, 200, 300, 400, 500, 600, 700, 800, 900,
    ]);
    expect(db.widest).toBe(1);
  });

  /** @scenario A search reads the list in bounded pages, one after the other */
  it("asks for no further page once the search is reset", async () => {
    db.rows = fill(500);
    let release!: () => void;
    db.holdOffset = { offset: 100, until: new Promise<void>((resolve) => (release = resolve)) };
    const user = await search();
    await waitFor(() => expect(db.offsets).toContain(100));
    await user.click(screen.getByRole("button", { name: "Reset" }));
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(db.offsets).not.toContain(200);
  });
});
