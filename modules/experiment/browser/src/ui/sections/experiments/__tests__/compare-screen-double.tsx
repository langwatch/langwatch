/**
 * The experiments list page against a doubled API, for the comparison tests. The API is doubled at
 * its boundary: a procedure the page was not meant to call throws.
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import { WORKFLOW_HOST_SLICE, type WorkflowHostSlice } from "@langwatch/workflow-contract";
import { QueryClient } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { useState } from "react";

export const server = {
  project: { id: "project_1", slug: "proj" },
  rows: [] as unknown[],
  runs: {} as Record<string, unknown[]>,
  /** Experiments whose runs call fails until it is retried. */
  failing: new Set<string>(),
  setups: {} as Record<string, unknown>,
  /** Setups that have not answered yet. */
  heldSetups: new Set<string>(),
  /** Runs whose read failed while the list's cached copy is still held. */
  failingHeld: new Set<string>(),
  /** Runs the list cached: held until read again after opening. */
  cachedRuns: new Set<string>(),
  /** Setups (by slug) whose read fails until it is retried. */
  failingSetups: new Set<string>(),
  /** Each (procedure, experiment) the comparison asked for, once. */
  asked: new Set<string>(),
  /** The projects the comparison asked in. */
  askedIn: new Set<string>(),
  /** The runs calls enabled in the latest render, by experiment. */
  enabledRuns: new Map<string, boolean>(),
};

export function resetServer() {
  server.project = { id: "project_1", slug: "proj" };
  server.rows = [];
  server.runs = {};
  server.failing = new Set();
  server.setups = {};
  server.heldSetups = new Set();
  server.cachedRuns = new Set();
  server.failingHeld = new Set();
  server.failingSetups = new Set();
  server.asked = new Set();
  server.askedIn = new Set();
  server.enabledRuns = new Map();
}

export const routerDouble = () => ({
  useRouter: () => ({ query: {}, pathname: "", isReady: true, push: () => void 0 }),
});
export const projectDouble = () => ({
  useOrganizationTeamProject: () => ({ project: server.project }),
});

type Ask = { procedure: string; id: string; enabled: boolean };

export async function apiDouble() {
  const { createApiFixture } = await import("@langwatch/test-harness/api-fixture");
  const fixture = <Shape extends object>(shape: Shape) => createApiFixture(shape, "experiment API");
  const mutation = () => ({ mutate: () => void 0, mutateAsync: () => void 0, isPending: false });
  const ask =
    (procedure: string, id: string) =>
    (input: unknown, options: { enabled?: boolean }): Ask => {
      const enabled = options.enabled ?? true;
      if (enabled) {
        server.asked.add(`${procedure}:${id}`);
        server.askedIn.add((input as { projectId: string }).projectId);
      }
      if (procedure === "runs") server.enabledRuns.set(id, enabled);
      return { procedure, id, enabled };
    };
  const answer = ({ ask: item, retry }: { ask: Ask; retry: () => void }) => {
    const { procedure, id, enabled } = item;
    const refetch = () => {
      server.failing.delete(id);
      server.failingHeld.delete(id);
      server.failingSetups.delete(id);
      retry();
    };
    const base = { refetch, isError: false, isPending: false };
    if (!enabled) return { ...base, data: undefined, isPending: true };
    if (procedure === "runs") {
      return server.failing.has(id)
        ? { ...base, data: undefined, isError: true }
        : {
            ...base,
            isError: server.failingHeld.has(id),
            data: { runs: server.runs[id] ?? [] },
            isFetching: server.cachedRuns.has(id),
            isFetchedAfterMount: !server.cachedRuns.has(id),
          };
    }
    if (server.heldSetups.has(id)) return { ...base, data: undefined, isPending: true };
    if (server.failingSetups.has(id)) return { ...base, data: undefined, isError: true };
    return { ...base, data: { workbenchState: server.setups[id] } };
  };
  return {
    experimentApi: fixture({
      useUtils: () =>
        fixture({
          experiments: fixture({
            getAllForEvaluationsList: fixture({
              invalidate: () => void 0,
              setQueriesData: () => void 0,
              fetch: () =>
                Promise.resolve({ experiments: server.rows, totalHits: server.rows.length }),
            }),
            getExperimentBatchEvaluationRuns: fixture({
              invalidate: () => void 0,
              fetch: () => Promise.resolve(),
            }),
          }),
        }),
      useQueries: (build: (t: unknown) => Ask[]) => {
        const [, setTick] = useState(0);
        const retry = () => setTick((tick) => tick + 1);
        return build({
          experiments: {
            getExperimentBatchEvaluationRuns: (input: { experimentId: string }, options: never) =>
              ask("runs", input.experimentId)(input, options),
            getEvaluationsV3BySlug: (input: { experimentSlug: string }, options: never) =>
              ask("setup", input.experimentSlug)(input, options),
          },
        }).map((item) => answer({ ask: item, retry }));
      },
      experiments: fixture({
        getAllForEvaluationsList: fixture({
          useQuery: () => ({
            isLoading: false,
            isFetching: false,
            isError: false,
            data: { experiments: server.rows, totalHits: server.rows.length },
            refetch: () => void 0,
          }),
        }),
        getExperimentBatchEvaluationRuns: fixture({
          useQuery: ({ experimentId }: { experimentId: string }) => ({
            isLoading: false,
            isFetching: false,
            fetchStatus: "idle",
            isSuccess: true,
            isError: false,
            refetch: () => void 0,
            data: { runs: server.runs[experimentId] ?? [] },
          }),
        }),
        /** Only an open row reads its setup; the list's rows never open here. */
        getEvaluationsV3BySlug: fixture({ useQuery: () => ({ data: undefined }) }),
        deleteExperiment: fixture({
          useMutation: (options?: { onSuccess?: (data: unknown, input: unknown) => void }) => ({
            mutate: (
              input: { experimentId: string },
              call?: { onSuccess?: () => void; onSettled?: () => void },
            ) => {
              server.rows = server.rows.filter(
                (row) => (row as { id: string }).id !== input.experimentId,
              );
              options?.onSuccess?.(undefined, input);
              call?.onSuccess?.();
              call?.onSettled?.();
            },
            isPending: false,
          }),
        }),
        copy: fixture({ useMutation: mutation }),
        saveEvaluationsV3: fixture({ useMutation: mutation }),
      }),
    }),
  };
}

export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
export const runOf = ({
  n = 1,
  passed,
  items = 200,
  decided = items,
  scored = true,
}: {
  n?: number;
  passed: number;
  items?: number;
  decided?: number;
  /** False: a finished run in which nothing was scored. */
  scored?: boolean;
}) => ({
  experimentId: "e",
  runId: `r${n}`,
  workflowVersion: null,
  timestamps: { createdAt: n * 1000, updatedAt: n * 1000, finishedAt: n * 1000 + 1 },
  progress: items,
  total: items,
  targets: [{ id: "t", name: "t", type: "prompt" }],
  summary: {
    datasetCost: 0.4,
    evaluationsCost: 0.1,
    datasetAverageDuration: 900,
    evaluations: scored
      ? {
          c: {
            name: "correct",
            averageScore: passed,
            averagePassed: passed,
            decidedItems: decided,
          },
        }
      : {},
  },
});

const SHARED_DATASET = { id: "d1", name: "Tickets" };

export const listRow = ({
  id,
  runs,
  dataset = SHARED_DATASET,
  overrides = {},
}: {
  id: string;
  runs: ReturnType<typeof runOf>[];
  /** Null: an experiment that recorded none. */
  dataset?: { id: string; name: string } | null;
  overrides?: Record<string, unknown>;
}) => ({
  id,
  slug: `slug-${id}`,
  name: `Experiment ${id}`,
  type: "BATCH_EVALUATION_V2",
  createdAt: new Date(0),
  archivedAt: null,
  projectId: "project_1",
  updatedAt: 0,
  workflowId: null,
  workbenchState: null,
  ...(dataset === null ? {} : { dataset }),
  runsSummary: {
    count: runs.length,
    primaryMetric: null,
    latestRun: { timestamps: runs.at(-1)!.timestamps },
  },
  ...overrides,
});

export function serve(
  specs: {
    id: string;
    passed: number;
    items?: number;
    decided?: number;
    scored?: boolean;
    dataset?: { id: string; name: string } | null;
  }[],
) {
  server.rows = specs.map((spec) => {
    const runs = [
      runOf({ passed: spec.passed, items: spec.items, decided: spec.decided, scored: spec.scored }),
    ];
    server.runs[spec.id] = runs;
    return listRow({ id: spec.id, runs, ...("dataset" in spec ? { dataset: spec.dataset } : {}) });
  });
}

export function publishWorkflowHost() {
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

export const tick = (user: ReturnType<typeof userEvent.setup>, id: string) =>
  user.click(screen.getByRole("checkbox", { name: `Select Experiment ${id} to compare` }));

export async function compare(user: ReturnType<typeof userEvent.setup>, ids: string[]) {
  for (const id of ids) await tick(user, id);
  await user.click(screen.getByRole("button", { name: "Compare" }));
}
