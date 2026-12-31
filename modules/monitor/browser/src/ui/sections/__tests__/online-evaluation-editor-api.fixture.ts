/** The API the editor's edit-screen suites run on: what it answers, and what was written to it. */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { LISTED, planOf, verdict, WINDOW } from "./online-evaluation-editor-moved.fixture.ts";
import { useRewriteDouble } from "./rewrite-query.fixture.ts";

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
  /** The versions and labels could not be read. */
  isVersionsReadFailed: false,
  /** What the server refuses of a query, by a text the query holds. */
  refusals: {} as Record<string, string>,
  /** Settles before a query Langy sends is read, for a check the test holds back. */
  queryRead: Promise.resolve() as Promise<void>,
  /** Settles before a write is answered, for a save the test holds back. */
  written: Promise.resolve() as Promise<void>,
  releaseWrites: (() => {}) as () => void,
  /** The traces Test it lists. */
  listed: [LISTED] as readonly Readonly<Record<string, unknown>>[],
  /** The traces a listing holds by its query and range, for a test that widens either. */
  listedFor: undefined as
    | ((input: Record<string, unknown>) => readonly Readonly<Record<string, unknown>>[])
    | undefined,
  /** The days the project keeps, when a listing's range starts before them. */
  cutToDays: undefined as number | undefined,
  /** The project's model providers, and whether LangWatch's hosted models are released to it. */
  providers: [{ provider: "openai", enabled: true }] as readonly Readonly<
    Record<string, unknown>
  >[],
  hostedReleased: true,
  /** What Edit with Langy answers, at once unless `held` is a list. */
  answer: undefined as unknown,
  held: undefined as (() => void)[] | undefined,
  /** The page tours the member closed. */
  closedTours: ["online_evaluation_editor"],
};

/** describeQuery as the server answers it. */
function describe(input: { level: string; query: string }) {
  const refused = Object.keys(store.refusals).find((text) => input.query.includes(text));
  if (refused === undefined) {
    return { valid: true, matchPlan: planOf(input), deterministicIssues: [] };
  }
  return { valid: false, issues: [{ field: "query", message: store.refusals[refused] }] };
}

export function resetStore(): void {
  store.writes = [];
  store.saved = undefined;
  store.evaluators = [];
  store.monitors = [];
  store.versions = {};
  store.isVersionsReadFailed = false;
  store.refuses = [];
  store.evaluatorRead = Promise.resolve();
  store.refusals = {};
  store.queryRead = Promise.resolve();
  store.written = Promise.resolve();
  store.releaseWrites = () => {};
  store.listed = [LISTED];
  store.listedFor = undefined;
  store.cutToDays = undefined;
  store.estimate = undefined;
  store.providers = [{ provider: "openai", enabled: true }];
  store.hostedReleased = true;
  store.answer = undefined;
  store.held = undefined;
  store.closedTours = ["online_evaluation_editor"];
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
        await store.written;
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
          monitors: {
            getAllForProject: invalidate,
            getById: invalidate,
            describeQuery: {
              fetch: async (input: { level: string; query: string }) => {
                await store.queryRead;
                return describe(input);
              },
            },
          },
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
        })) as never,
        monitors: createApiFixture(
          {
            getAllForProject: {
              useQuery: (_input: unknown, options?: { enabled?: boolean }) =>
                answered(options?.enabled === false ? undefined : store.monitors),
            },
            rewriteQuery: { useMutation: () => useRewriteDouble(store) },
            describeQuery: {
              useQuery: (input: { level: string; query: string }, options: { enabled: boolean }) =>
                answered(options.enabled ? describe(input) : undefined),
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
        user: {
          getDismissedTours: { useQuery: () => answered({ tours: store.closedTours }) },
          dismissTour: {
            useMutation: () => ({
              mutate: (input: Record<string, unknown>) =>
                store.writes.push({ procedure: "user.dismissTour", input }),
            }),
          },
        } as never,
        evaluators: createApiFixture(
          {
            create: mutation("evaluators.create", () => ({ id: "evaluator_1" })),
            checkUpdate: mutation("evaluators.checkUpdate", () => undefined),
            update: mutation("evaluators.update", () => ({ id: "evaluator_1", version: 2 })),
            assignLabel: mutation("evaluators.assignLabel", () => ({})),
            getCreationAllowance: { useQuery: () => answered(undefined) },
            listVersions: {
              useQuery: ({ evaluatorId }: { evaluatorId: string }) =>
                store.isVersionsReadFailed
                  ? { ...answered(undefined), isError: true }
                  : answered(store.versions[evaluatorId] ?? NOTHING_HELD),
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
            testEvaluator: { useMutation: () => ({}) },
            generateOnlineEvaluationSampleRows: { useMutation: () => ({}) },
            testOnlineEvaluation: mutation("test", () => ({
              window: WINDOW,
              traces: [verdict()],
              hasMore: false,
              totalCostUsd: 0,
              hasLateCosts: false,
            })),
            backtestOnlineEvaluation: mutation("backtest", () => BACKTESTED),
            previewOnlineEvaluationTest: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (String(input.query).includes("media_refs")) return answered(undefined);
                if (options.enabled) store.writes.push({ procedure: "preview", input });
                return answered(
                  options.enabled
                    ? {
                        window: WINDOW,
                        traces: store.listedFor?.(input) ?? store.listed,
                        hasMore: false,
                        cutToDays: store.cutToDays,
                      }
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
          listAllForProjectForFrontend: { useQuery: () => answered(store.providers) },
        } as never,
        instantEval: {
          access: { useQuery: () => answered({ hostedReleased: store.hostedReleased }) },
        } as never,
        traces: { getFieldNames: { useQuery: () => answered(undefined) } } as never,
      },
      "monitorApi",
    ),
  };
}
