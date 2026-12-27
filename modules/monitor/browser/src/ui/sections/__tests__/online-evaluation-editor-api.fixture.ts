/** The API the editor's edit-screen suites run on: what it answers, and what was written to it. */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { LISTED, planOf, verdict, WINDOW } from "./online-evaluation-editor-moved.fixture.ts";

type EvaluatorRow = Readonly<{ id: string }> & Readonly<Record<string, unknown>>;

export const store = {
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  saved: undefined as unknown,
  /** The project's evaluators; undefined when they fail to load. */
  evaluators: [] as readonly EvaluatorRow[] | undefined,
  /** Settles before an evaluator is read, for a read the test holds back. */
  evaluatorRead: Promise.resolve() as Promise<void>,
  /** The project's online evaluations. */
  monitors: [] as readonly Readonly<Record<string, unknown>>[],
  /** What the cost strip is answered; undefined while it is counted. */
  estimate: undefined as unknown,
  /** The procedures the server refuses. */
  refuses: [] as string[],
  /** Each evaluator's versions and labels. */
  versions: {} as Record<string, unknown>,
};

export function resetStore(): void {
  store.writes = [];
  store.saved = undefined;
  store.evaluators = [];
  store.monitors = [];
  store.versions = {};
  store.refuses = [];
  store.evaluatorRead = Promise.resolve();
  store.estimate = undefined;
}

export function wrote(procedure: string): Record<string, unknown>[] {
  return store.writes.filter((write) => write.procedure === procedure).map((write) => write.input);
}

const BACKTESTED = {
  rows: [],
  rowCount: 0,
  agreement: { matched: 0, compared: 0 },
  totalCostUsd: 0,
  hasLateCosts: false,
};

/** The monitor API the edit screen reads and writes, keeping every write in `store`. */
export function monitorApiModule() {
  const invalidate = { invalidate: () => Promise.resolve() };
  const NOTHING_HELD = { versions: [], labels: [], availableLabels: [] };
  const mutation = (procedure: string, answer: (input: Record<string, unknown>) => unknown) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: Record<string, unknown>) => {
        if (store.refuses.includes(procedure)) throw new Error("refused");
        store.writes.push({ procedure, input });
        return answer(input);
      },
    }),
  });
  const answered = (data: unknown) => ({
    data,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: () => Promise.resolve(),
  });
  return {
    monitorApi: createApiFixture<MonitorApiMap & { useUtils: unknown }>(
      {
        useUtils: (() => ({
          monitors: { getAllForProject: invalidate, getById: invalidate },
          evaluators: {
            listVersions: { ...invalidate, fetch: () => Promise.resolve(NOTHING_HELD) },
            getAll: invalidate,
            getCreationAllowance: invalidate,
            getById: {
              fetch: async ({ id }: { id: string }) => {
                await store.evaluatorRead;
                if (!store.evaluators) throw new Error("read_failed");
                return store.evaluators.find((one) => one.id === id) ?? null;
              },
            },
          },
          evaluations: {
            previewOnlineEvaluationTest: {
              fetch: (input: Record<string, unknown>) => {
                store.writes.push({ procedure: "backtestList", input });
                return Promise.resolve({ traces: [LISTED], hasMore: false, cutToDays: null });
              },
            },
          },
        })) as never,
        monitors: createApiFixture(
          {
            getAllForProject: {
              useQuery: (_input: unknown, options?: { enabled?: boolean }) =>
                answered(options?.enabled === false ? undefined : store.monitors),
            },
            rewriteQuery: { useMutation: () => ({ isPending: false, isError: false }) },
            describeQuery: {
              useQuery: (input: { level: string; query: string }, options: { enabled: boolean }) =>
                answered(
                  options.enabled
                    ? { valid: true, matchPlan: planOf(input), deterministicIssues: [] }
                    : undefined,
                ),
            },
            getById: { useQuery: () => answered(store.saved) },
            getPiiCheckTerms: {
              useQuery: () => answered({ kind: "charged", pausedUntil: null }),
            },
            create: mutation("monitors.create", () => ({ id: "monitor_new" })),
            update: mutation("monitors.update", (input) => ({ id: input.id })),
          } as never,
          "monitorApi.monitors",
        ),
        evaluators: createApiFixture(
          {
            create: mutation("evaluators.create", () => ({ id: "evaluator_1" })),
            checkUpdate: mutation("evaluators.checkUpdate", () => undefined),
            update: mutation("evaluators.update", () => ({ id: "evaluator_1", version: 2 })),
            assignLabel: mutation("evaluators.assignLabel", () => ({})),
            getCreationAllowance: { useQuery: () => answered(undefined) },
            listVersions: {
              useQuery: ({ evaluatorId }: { evaluatorId: string }) =>
                answered(
                  store.versions[evaluatorId] ?? { versions: [], labels: [], availableLabels: [] },
                ),
            },
            getAll: {
              useQuery: (_input: unknown, options: { enabled: boolean }) => ({
                ...answered(options.enabled ? store.evaluators : undefined),
                isError: store.evaluators === undefined,
                refetch: () => {
                  store.writes.push({ procedure: "evaluators.refetch", input: {} });
                  return Promise.resolve();
                },
              }),
            },
          } as never,
          "monitorApi.evaluators",
        ),
        evaluationReviews: createApiFixture(
          { getCorrections: { useQuery: () => answered(undefined) } } as never,
          "monitorApi.evaluationReviews",
        ),
        evaluations: createApiFixture(
          {
            availableEvaluators: { useQuery: () => answered({ "presidio/pii_detection": {} }) },
            listOnlineEvaluationSummaries: { useQuery: () => answered(undefined) },
            estimateOnlineEvaluationCost: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (options.enabled) store.writes.push({ procedure: "estimate", input });
                return answered(options.enabled ? store.estimate : undefined);
              },
            },
            testOnlineEvaluation: mutation("test", () => ({
              window: WINDOW,
              traces: [verdict()],
              hasMore: false,
              totalCostUsd: 0,
              hasLateCosts: false,
            })),
            backtestOnlineEvaluation: mutation("backtest", () => BACKTESTED),
            backtestOnlineEvaluationOnTraces: mutation("backtestOnTraces", () => ({
              ...BACKTESTED,
              window: WINDOW,
              hasMore: false,
            })),
            previewOnlineEvaluationTest: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (String(input.query).includes("media_refs")) return answered(undefined);
                if (options.enabled) store.writes.push({ procedure: "preview", input });
                return answered(
                  options.enabled
                    ? { window: WINDOW, traces: [LISTED], hasMore: false }
                    : undefined,
                );
              },
            },
          } as never,
          "monitorApi.evaluations",
        ),
        plan: { getActivePlan: { useQuery: () => answered({ type: "FREE" }) } } as never,
        currency: {
          billedCurrency: { useQuery: () => answered(undefined) },
          detectCurrency: { useQuery: () => answered({ currency: "USD" }) },
        } as never,
        dataPrivacy: createApiFixture(
          {
            getPiiRedactionLevel: { useQuery: () => answered({ level: "ESSENTIAL" }) },
            turnOnPiiRedaction: mutation("dataPrivacy.turnOn", () => ({})),
          } as never,
          "monitorApi.dataPrivacy",
        ),
        modelProvider: {
          listDecisionModelsForProject: { useQuery: () => answered([]) },
          getResolvedDefault: { useQuery: () => answered(null) },
          listAllForProjectForFrontend: {
            useQuery: () => answered([{ provider: "openai", enabled: true }]),
          },
        } as never,
        instantEval: { access: { useQuery: () => answered({ hostedReleased: true }) } } as never,
        traces: { getFieldNames: { useQuery: () => answered(undefined) } } as never,
      },
      "monitorApi",
    ),
  };
}
