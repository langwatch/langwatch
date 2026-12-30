/**
 * A run must not start while this tab still holds an unsaved edit.
 * @vitest-environment jsdom
 * @see specs/langy/langy-ui-actions.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LangyUiActionHandlers } from "../../../../model/langy/ui-actions/langy-ui-action-types.ts";

/** What the page hands to `useRegisterLangyActions`, captured on render. */
const captured = vi.hoisted(() => ({
  handlers: undefined as LangyUiActionHandlers | undefined,
}));

/** The order the two boundaries were reached in. This is the whole assertion. */
const calls = vi.hoisted(() => [] as string[]);

const saveNow = vi.hoisted(() =>
  vi.fn(async () => {
    // A save is a network round trip, so the run must still be waiting on the
    // far side of it. Resolving synchronously would let a handler that never
    // awaited look correct.
    await new Promise((resolve) => setTimeout(resolve, 0));
    calls.push("save");
    return "saved" as const;
  }),
);

const executeEvaluation = vi.hoisted(() =>
  vi.fn(async (_scope?: unknown, options?: { onRunStarted?: (id: string) => void }) => {
    calls.push("run");
    // The real hook names the run from the stream's FIRST FRAME, which lands
    // after the request opens. Naming it in the same tick would let a handler
    // that never awaited the stream look correct here and answer `undefined`
    // against the real one.
    await new Promise((resolve) => setTimeout(resolve, 0));
    options?.onRunStarted?.("swift-bold-fox");
    // The run then keeps streaming. The handler must answer while it does,
    // which is what "without waiting for the run" means.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }),
);

vi.mock("../../../../behavior/workbench-result-feedback-scope.tsx", () => ({
  WorkbenchResultFeedbackScope: ({ children }: { children: unknown }) => children,
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({
    query: { slug: "exp-1" },
    pathname: "",
    replace: vi.fn(),
  }),
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project_1", slug: "proj" },
  }),
}));

vi.mock("../../../../behavior/experiments-v3/use-evaluations-v3-store.ts", () => ({
  useEvaluationsV3Store: Object.assign(
    (selector: (s: unknown) => unknown) =>
      selector({
        name: "My Experiment",
        setName: vi.fn(),
        datasets: [],
        targets: [],
        reset: vi.fn(),
        addEvaluator: vi.fn(),
        removeEvaluator: vi.fn(),
        ui: {
          autosaveStatus: {
            evaluation: "idle",
            dataset: "idle",
            evaluationError: null,
            datasetError: null,
          },
        },
      }),
    { getState: () => ({ applyWorkbenchAction: vi.fn() }) },
  ),
}));

vi.mock("../../../../behavior/experiments-v3/use-autosave-evaluations-v3.ts", () => ({
  useAutosaveEvaluationsV3: () => ({
    isLoading: false,
    isNotFound: false,
    isError: false,
    error: null,
    reset: vi.fn(),
    isDirty: false,
    reloadFromServer: vi.fn(),
    saveNow,
  }),
}));

vi.mock("../../../../behavior/experiments-v3/use-execute-evaluation.ts", () => ({
  useExecuteEvaluation: () => ({
    execute: executeEvaluation,
    // The page reports the run's progress to the Langy panel, so the mock
    // has to answer the same shape the real hook does.
    status: "idle",
    progress: { completed: 0, total: 0 },
  }),
}));

vi.mock("../../../../behavior/experiments-v3/use-saved-dataset-loader.ts", () => ({
  useSavedDatasetLoader: () => ({ isLoading: false }),
}));

vi.mock("../../../../behavior/experiments-v3/use-target-name.ts", () => ({
  useTargetNames: () => [],
}));

vi.mock("../../../../behavior/experiments-v3/use-workbench-update-listener.ts", () => ({
  useWorkbenchUpdateListener: () => ({ stale: undefined, reload: vi.fn() }),
}));

vi.mock("../../../../behavior/experiments-v3/use-lambda-warmup.ts", () => ({
  useLambdaWarmup: () => undefined,
}));

vi.mock("../../../../behavior/experiments-v3/use-optimize-with-langy.ts", () => ({
  useOptimizeWithLangy: () => undefined,
}));

vi.mock("../../langy/langy-page-context.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof langyPageRegistrationModule>();
  return {
    ...actual,
    useRegisterLangyHandlers: () => undefined,
    useRegisterLangyActions: (handlers: LangyUiActionHandlers) => {
      captured.handlers = handlers;
    },
  };
});

vi.mock("../../../../ui/sections/experiments-v3/evaluations-v3-table.tsx", () => ({
  EvaluationsV3Table: () => null,
}));
vi.mock("../../../../ui/sections/experiments-v3/saved-dataset-loaders.tsx", () => ({
  SavedDatasetLoaders: () => null,
}));
vi.mock("../../../../ui/sections/experiments-v3/history-button.tsx", () => ({
  HistoryButton: () => null,
}));
vi.mock("../../../../ui/sections/experiments-v3/table-settings-menu.tsx", () => ({
  TableSettingsMenu: () => null,
}));
vi.mock("../../../../ui/sections/experiments-v3/undo-redo.tsx", () => ({
  UndoRedo: () => null,
}));
vi.mock("../../../../ui/sections/experiments-v3/run-evaluation-button.tsx", () => ({
  RunEvaluationButton: () => null,
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    openDrawer: vi.fn(),
    closeDrawer: vi.fn(),
    drawerOpen: () => false,
  }),
  useDrawerParams: () => ({}),
  getComplexProps: () => ({}),
  setFlowCallbacks: vi.fn(),
}));

vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({}),
    useQueries: () => [],
  },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    useUtils: () => ({}),
    evaluators: {
      create: { useMutation: () => ({ mutate: vi.fn() }) },
      update: { useMutation: () => ({ mutate: vi.fn() }) },
      delete: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    useUtils: () => ({}),
    prompts: {
      create: { useMutation: () => ({ mutate: vi.fn() }) },
      update: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: {
    useUtils: () => ({}),
    dataset: { upsert: { useMutation: () => ({ mutate: vi.fn() }) } },
    datasetRecord: { create: { useMutation: () => ({ mutate: vi.fn() }) } },
  },
}));

import type * as langyPageRegistrationModule from "../../langy/langy-page-context.tsx";
import ExperimentsWorkbenchPage from "../workbench.screen.tsx";

describe("given the page holds an edit the agent has just made", () => {
  afterEach(() => {
    calls.length = 0;
    captured.handlers = undefined;
    vi.clearAllMocks();
  });

  describe("when the agent dispatches workbench.run", () => {
    /** @scenario A run waits for the page's own edits to be saved first */
    it("saves before the run starts", async () => {
      renderWithDesignSystem(<ExperimentsWorkbenchPage />);

      const runAction = captured.handlers?.["workbench.run"];
      expect(runAction).toBeTruthy();

      await runAction!.run({} as never);

      // Order, not counts: a run that starts first writes its results as a
      // newer version and the pending save is refused behind it.
      expect(calls).toEqual(["save", "run"]);
    });

    /** @scenario A run answers with the id of the run it started */
    it("answers with the run id, without waiting for the run", async () => {
      renderWithDesignSystem(<ExperimentsWorkbenchPage />);

      const answer = await captured.handlers?.["workbench.run"]?.run({} as never);

      expect(answer).toEqual({
        runId: "swift-bold-fox",
        status: "running",
      });
    });
  });
});
