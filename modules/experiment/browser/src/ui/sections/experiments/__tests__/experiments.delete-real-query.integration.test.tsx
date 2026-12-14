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
  /** Set to hold every later list read on the wire. */
  hold: undefined as Promise<void> | undefined,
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
vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({
      experiments: {
        // Like tRPC's invalidate with no input: it marks every key of the procedure.
        getAllForEvaluationsList: {
          invalidate: () => db.client?.invalidateQueries({ queryKey: ["list"] }),
          setQueriesData: (input: object, _filters: object, updater: (page: never) => never) =>
            db.client?.setQueriesData({ queryKey: ["list", input] }, updater),
        },
        getExperimentBatchEvaluationRuns: { invalidate: vi.fn(), fetch: () => Promise.resolve() },
      },
    }),
    experiments: {
      getAllForEvaluationsList: {
        useQuery: (input: { pageSize?: number }, options: Record<string, unknown>) =>
          react.useQuery({
            ...options,
            queryKey: ["list", input],
            queryFn: async () => {
              await db.hold;
              const page = input.pageSize === 25 || input.pageSize === undefined ? 25 : 10_000;
              return {
                experiments: db.rows.slice(0, page).map((row) => ({
                  ...row,
                  slug: row.id,
                  type: "BATCH_EVALUATION_V2",
                  createdAt: new Date(),
                  archivedAt: null,
                  projectId: "project_1",
                  updatedAt: Date.now(),
                  workflowId: null,
                  workbenchState: null,
                  runsSummary: {
                    count: 0,
                    latestRun: { timestamps: { createdAt: 0, updatedAt: 0 } },
                  },
                })),
                totalHits: db.rows.length,
              };
            },
          }),
      },
      getExperimentBatchEvaluationRuns: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
      },
      getExperimentBatchEvaluationRun: {
        useQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
      },
      getEvaluationsV3BySlug: { useQuery: () => ({ data: undefined }) },
      deleteExperiment: {
        useMutation: (options?: {
          onSuccess?: (data: unknown, input: { experimentId: string }) => void;
        }) => ({
          mutate: (input: { experimentId: string }, call?: { onSettled?: () => void }) => {
            db.rows = db.rows.filter((row) => row.id !== input.experimentId);
            options?.onSuccess?.(undefined, input);
            call?.onSettled?.();
          },
          isPending: false,
        }),
      },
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
  db.hold = undefined;
  db.rows = [
    { id: "alpha", name: "Alpha tickets" },
    { id: "beta", name: "Beta tickets" },
  ];
  publishWorkflowHost();
});
afterEach(cleanup);

async function openAndDeleteAlpha({
  holdReads = false,
  seed,
}: { holdReads?: boolean; seed?: (client: QueryClient) => void } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 300_000 } } });
  db.client = client;
  seed?.(client);
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderWithDesignSystem(
    <QueryClientProvider client={client}>
      <Shell />
    </QueryClientProvider>,
  );
  await user.type(await screen.findByRole("searchbox", { name: "Search experiments" }), "tickets");
  await screen.findByText("Alpha tickets");
  await user.click(screen.getByRole("button", { name: "Actions for Alpha tickets" }));
  await user.click(await screen.findByText("Delete"));
  if (holdReads) db.hold = new Promise(() => void 0);
  await user.click(await screen.findByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByText("Alpha tickets")).toBeNull());
  return user;
}

describe("given a search over a list held by a real query client", () => {
  /** @scenario Every row action keeps working */
  it("keeps a deleted row gone after Reset", async () => {
    const user = await openAndDeleteAlpha();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(await screen.findByText("Beta tickets")).toBeTruthy();
    expect(screen.queryByText("Alpha tickets")).toBeNull();
  });

  /** @scenario A deleted experiment leaves the list at once */
  it("does not draw the deleted row while the list is still being read again", async () => {
    const user = await openAndDeleteAlpha({ holdReads: true });
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(await screen.findByText("Beta tickets")).toBeTruthy();
    expect(screen.queryByText("Alpha tickets")).toBeNull();
  });

  /** @scenario A deleted experiment leaves the list at once */
  it("takes the deleted row out of a cached page that held only that row", async () => {
    const page2Key = ["list", { projectId: "project_1", pageOffset: 25, pageSize: 25 }];
    const row = { id: "alpha", name: "Alpha tickets", slug: "alpha" };
    await openAndDeleteAlpha({
      seed: (client) => client.setQueryData(page2Key, { experiments: [row], totalHits: 26 }),
    });
    expect(db.client?.getQueryData(page2Key)).toEqual({ experiments: [], totalHits: 25 });
  });

  /** @scenario Every row action keeps working */
  it("keeps a deleted row gone after leaving the page and coming back", async () => {
    const user = await openAndDeleteAlpha();
    await user.click(screen.getByRole("button", { name: "leave" }));
    await user.click(screen.getByRole("button", { name: "leave" }));
    expect(await screen.findByText("Beta tickets")).toBeTruthy();
    expect(screen.queryByText("Alpha tickets")).toBeNull();
  });
});
