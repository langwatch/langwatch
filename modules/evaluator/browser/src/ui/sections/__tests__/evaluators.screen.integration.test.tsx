/**
 * @vitest-environment jsdom
 * Spec: specs/evaluations/evaluation-pages.feature
 * @see modules/model-provider/specs/saved-model-notice.feature
 */

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import EvaluatorsScreen from "../evaluators.screen.tsx";
import { FakeEvaluatorHost, renderWithEvaluatorHost } from "./testing.tsx";

const { state } = vi.hoisted(() => ({
  state: {
    evaluators: [] as Record<string, unknown>[],
    isLoading: false,
    related: { workflow: null as { id: string; name: string } | null },
    monitors: [] as {
      id: string;
      name: string;
      evaluatorId: string | null;
      executionMode?: string;
    }[],
    relatedLoading: false,
  },
}));

const calls = vi.hoisted(() => ({
  deleteEvaluator: vi.fn(),
  cascadeArchive: vi.fn(),
  syncFromSource: vi.fn(),
  copyEvaluator: vi.fn(),
  invalidateAll: vi.fn(),
  invalidateLimit: vi.fn(),
}));

const { mutation } = vi.hoisted(() => {
  const mutation = (spy: (input: unknown) => unknown) => ({
    useMutation: (options?: {
      onSuccess?: (result: unknown, variables: unknown) => void;
      onError?: (error: unknown) => void;
    }) => ({
      isPending: false,
      mutate: (
        input: unknown,
        perCall?: { onSuccess?: () => void; onError?: (error: unknown) => void },
      ) => {
        const result = spy(input);
        options?.onSuccess?.(result, input);
        perCall?.onSuccess?.();
      },
      mutateAsync: async (input: unknown) => spy(input),
    }),
  });
  return { mutation };
});

vi.mock("../../../behavior/evaluator-api.ts", () => {
  return {
    evaluatorApi: {
      useUtils: () => ({
        evaluators: { getAll: { invalidate: calls.invalidateAll } },
        licenseEnforcement: { checkLimit: { invalidate: calls.invalidateLimit } },
      }),
      monitors: {
        getAllForProject: { useQuery: () => ({ data: state.monitors, isLoading: false }) },
      },
    },
  };
});
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    useUtils: () => ({
      evaluators: { getAll: { invalidate: calls.invalidateAll } },
      licenseEnforcement: { checkLimit: { invalidate: calls.invalidateLimit } },
    }),
    evaluators: {
      getAll: {
        useQuery: () => ({ data: state.evaluators, isLoading: state.isLoading }),
      },
      getRelatedEntities: {
        useQuery: () => ({ data: state.related, isLoading: state.relatedLoading }),
      },
      getCopies: { useQuery: () => ({ data: [], isLoading: false, isError: false }) },
      getHistory: { useQuery: () => ({ data: [], isLoading: false, isError: false }) },
      delete: mutation(calls.deleteEvaluator),
      cascadeArchive: mutation(calls.cascadeArchive),
      syncFromSource: mutation(calls.syncFromSource),
      copy: mutation(calls.copyEvaluator),
      pushToCopies: mutation(vi.fn()),
    },
  },
}));

vi.mock("../../../behavior/lent-model-provider.tsx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SavedModelNotice: ({ models }: { models: readonly string[] }) =>
    models.length > 0 ? <p>Notice for {models.join(", ")}</p> : null,
}));

const evaluator = (overrides: Record<string, unknown> = {}) => ({
  id: "eval_1",
  name: "Answer relevancy",
  slug: "answer-relevancy",
  type: "evaluator",
  config: { evaluatorType: "langevals/answer_relevancy" },
  updatedAt: new Date("2026-08-01T00:00:00Z"),
  ...overrides,
});

beforeEach(() => {
  state.evaluators = [evaluator()];
  state.isLoading = false;
  state.related = { workflow: null };
  state.monitors = [];
  state.relatedLoading = false;
  calls.deleteEvaluator.mockReset().mockReturnValue({});
  calls.cascadeArchive.mockReset().mockReturnValue({
    archivedWorkflow: null,
  });
  calls.syncFromSource.mockReset().mockReturnValue({ ok: true });
  calls.invalidateAll.mockReset();
  calls.invalidateLimit.mockReset();
});

afterEach(cleanup);

describe("given a project with no evaluators", () => {
  describe("when the library is opened", () => {
    /** @scenario "An empty evaluator library explains what an evaluator is for" */
    it("says there are none yet and offers to create the first", () => {
      state.evaluators = [];
      renderWithEvaluatorHost(<EvaluatorsScreen />);

      expect(screen.getByText("No evaluators yet")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Create your first evaluator/ }),
      ).toBeInTheDocument();
    });
  });
});

describe("given a project with evaluators", () => {
  describe("when an evaluator judges with a model that shuts down", () => {
    /** @scenario "The evaluators list says it on the evaluator's card" */
    it.each([false, true])("says it on its card, with the editor on: %s", (editorEnabled) => {
      const config = {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5.4-nano" },
      };
      state.evaluators = [evaluator({ config }), evaluator({ id: "eval_2", name: "Plain" })];
      renderWithEvaluatorHost(<EvaluatorsScreen />, new FakeEvaluatorHost({ editorEnabled }));

      expect(screen.getAllByText(/^Notice for/).map((notice) => notice.textContent)).toEqual([
        "Notice for openai/gpt-5.4-nano",
      ]);
      expect(screen.getByTestId("evaluator-card-eval_1")).toContainElement(
        screen.getByText(/^Notice for/),
      );
    });
  });

  describe("when the library is opened", () => {
    /** @scenario "Each evaluator is one card" */
    it("renders one card per evaluator", () => {
      state.evaluators = [evaluator(), evaluator({ id: "eval_2", name: "Faithfulness" })];
      renderWithEvaluatorHost(<EvaluatorsScreen />);

      expect(screen.getByText("Answer relevancy")).toBeInTheDocument();
      expect(screen.getByText("Faithfulness")).toBeInTheDocument();
    });
  });

  describe("when a new evaluator is asked for", () => {
    /** @scenario "Creating an evaluator asks the application for the category picker" */
    it("asks the application for the category picker", async () => {
      const { host } = renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /New Evaluator/ }));

      expect(host.overlays).toEqual([{ drawer: "evaluatorCategorySelector" }]);
    });
  });

  describe("when a code evaluator and a built-in one are edited", () => {
    /** @scenario "Editing a code evaluator asks for the code editor and not the settings editor" */
    it("asks for the editor each kind actually has", async () => {
      state.evaluators = [
        evaluator({ id: "eval_code", name: "Custom check", type: "code", config: {} }),
      ];
      const { host } = renderWithEvaluatorHost(<EvaluatorsScreen />);
      await userEvent.click(screen.getByRole("button", { name: "Custom check" }));

      expect(host.overlays).toEqual([
        { drawer: "codeEvaluatorEditor", params: { evaluatorId: "eval_code" } },
      ]);

      cleanup();
      state.evaluators = [evaluator()];
      const second = renderWithEvaluatorHost(<EvaluatorsScreen />);
      await userEvent.click(screen.getByRole("button", { name: "Answer relevancy" }));

      expect(second.host.overlays).toEqual([
        {
          drawer: "evaluatorEditor",
          params: { evaluatorId: "eval_1", evaluatorType: "langevals/answer_relevancy" },
        },
      ]);
    });
  });

  describe("when one evaluator's history is opened", () => {
    /** @scenario "The history I am reading is in the address" */
    it("opens the evaluatorHistory drawer naming the evaluator", async () => {
      const { host } = renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await userEvent.click(await screen.findByText("View history"));

      expect(host.overlays).toEqual([
        {
          drawer: "evaluatorHistory",
          params: { evaluatorId: "eval_1", evaluatorName: "Answer relevancy" },
        },
      ]);
      expect(host.queries).toEqual([]);
    });
  });

  describe("when a replica is pulled back in line with its source", () => {
    /** @scenario "Each evaluator is one card" */
    it("reports the update", async () => {
      state.evaluators = [evaluator({ copiedFromEvaluatorId: "eval_source" })];
      const { host } = renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await userEvent.click(await screen.findByText("Update from source"));

      expect(calls.syncFromSource).toHaveBeenCalledWith({
        projectId: "proj-1",
        evaluatorId: "eval_1",
      });
      expect(host.successes[0]?.title).toBe("Evaluator updated");
    });
  });
});

describe("given the evaluator editor's pages", () => {
  const JUDGE = evaluator({
    id: "eval_judge",
    name: "Polite",
    config: { evaluatorType: "langevals/llm_boolean" },
  });

  async function open(
    name: string | RegExp,
    options: { editorEnabled: boolean; grants?: string[] },
  ) {
    const { host } = renderWithEvaluatorHost(
      <EvaluatorsScreen />,
      new FakeEvaluatorHost({
        editorEnabled: options.editorEnabled,
        ...(options.grants ? { grants: new Set(options.grants) } : {}),
      }),
    );
    await userEvent.click(screen.getByRole("button", { name }));
    cleanup();
    return host;
  }

  /** @scenario "New evaluator opens the page" */
  it("goes to the new evaluator's page", async () => {
    const host = await open(/New Evaluator/, { editorEnabled: true });
    expect(host.navigations).toEqual(["/web-app/evaluators/new"]);
    expect(host.overlays).toEqual([]);
  });

  /** @scenario "A judge, code, exact check or PII evaluator opens its page" */
  it.each([
    { evaluatorType: "langevals/llm_boolean" },
    { evaluatorType: "langevals/llm_category" },
    { evaluatorType: "presidio/pii_detection" },
    { evaluatorType: "langevals/exact_match" },
    { evaluatorType: "langevals/basic" },
    { type: "code" },
  ])("goes to the evaluator's page for $evaluatorType$type", async ({ type, ...config }) => {
    state.evaluators = [evaluator({ type: type ?? "evaluator", config })];
    const host = await open("Answer relevancy", { editorEnabled: true });
    expect(host.navigations).toEqual(["/web-app/evaluators/eval_1"]);
    expect(host.overlays).toEqual([]);
  });

  /** @scenario "A ready-made evaluator opens in the drawer" */
  it.each([
    { type: "evaluator", config: { evaluatorType: "ragas/faithfulness" } },
    { type: "workflow", config: {} },
  ])("opens the drawer for a ready-made $type", async (overrides) => {
    state.evaluators = [evaluator(overrides)];
    const host = await open("Answer relevancy", { editorEnabled: true });
    expect(host.navigations).toEqual([]);
    expect(host.overlays).toHaveLength(1);
  });

  /** @scenario "Every evaluator opens in the drawer while the editor is off" */
  it("opens the drawers while the editor is off", async () => {
    state.evaluators = [JUDGE];
    const created = await open(/New Evaluator/, { editorEnabled: false });
    expect(created.overlays).toEqual([{ drawer: "evaluatorCategorySelector" }]);
    const opened = await open("Polite", { editorEnabled: false });
    expect(opened.overlays).toEqual([
      {
        drawer: "evaluatorEditor",
        params: { evaluatorId: "eval_judge", evaluatorType: "langevals/llm_boolean" },
      },
    ]);
    expect([...created.navigations, ...opened.navigations]).toEqual([]);
  });

  /** @scenario "The list draws the engine cards with the editor on" */
  it("shows the engine, the version, what is judged and what uses it", async () => {
    const settings = { prompt: "Is the reply polite?\nReply: {{output}}" };
    state.evaluators = [
      { ...JUDGE, version: 3, config: { evaluatorType: "langevals/llm_boolean", settings } },
    ];
    state.monitors = [
      { id: "m1", name: "Chat", evaluatorId: "eval_judge", executionMode: "ON_MESSAGE" },
      { id: "m2", name: "Block", evaluatorId: "eval_judge", executionMode: "AS_GUARDRAIL" },
    ];
    renderWithEvaluatorHost(<EvaluatorsScreen />, new FakeEvaluatorHost({ editorEnabled: true }));
    const card = screen.getByTestId("evaluator-card-eval_judge");
    expect(card.querySelector("[data-engine=llm_judge]")).not.toBeNull();
    for (const text of ["v3", "Is the reply polite?", "Online evaluation", "Guardrail"]) {
      expect(within(card).getByText(text)).toBeInTheDocument();
    }
    await userEvent.click(within(card).getByRole("button", { name: "Actions for Polite" }));
    for (const name of ["Edit", "Use via API", "Replicate to another project", "Delete"]) {
      expect(await screen.findByRole("menuitem", { name })).toBeInTheDocument();
    }
    cleanup();

    renderWithEvaluatorHost(<EvaluatorsScreen />, new FakeEvaluatorHost({ editorEnabled: false }));
    const before = screen.getByTestId("evaluator-card-eval_judge");
    expect(before.querySelector("[data-engine]")).toBeNull();
    expect(screen.getByText(/reusable scoring functions/)).toBeInTheDocument();
  });

  /** @scenario "A member who only views evaluations gets the drawer" */
  it("opens the drawer for a member who cannot manage evaluations", async () => {
    state.evaluators = [JUDGE];
    const host = await open("Polite", { editorEnabled: true, grants: ["evaluations:view"] });
    expect(host.navigations).toEqual([]);
    expect(host.overlays).toHaveLength(1);
  });
});

describe("given an evaluator other things depend on", () => {
  beforeEach(() => {
    state.related = { workflow: { id: "wf_1", name: "Relevancy workflow" } };
    state.monitors = [
      { id: "mon_1", name: "Relevancy on production", evaluatorId: "eval_1" },
      { id: "mon_2", name: "Relevancy on staging", evaluatorId: "eval_1" },
      { id: "mon_3", name: "Toxicity on production", evaluatorId: "eval_2" },
    ];
  });

  describe("when its deletion is started", () => {
    /** @scenario "A delete names what it would take with it before I confirm" */
    it("names the workflow and the online evaluations before the confirmation is armed", async () => {
      renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await userEvent.click(await screen.findByText("Delete"));

      const dialog = await screen.findByRole("alertdialog");
      expect(within(dialog).getByText("Workflows (1)").parentElement).toHaveTextContent("archived");
      expect(within(dialog).getByText("Online Evaluations (2)").parentElement).toHaveTextContent(
        "deleted",
      );
      expect(within(dialog).getByText("Relevancy on production")).toBeInTheDocument();
    });

    /** @scenario "A delete is not armed until I type the confirmation" */
    it("refuses the delete until the reader types the word", async () => {
      renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await userEvent.click(await screen.findByText("Delete"));

      expect(await screen.findByTestId("cascade-archive-confirm-button")).toBeDisabled();

      await userEvent.type(screen.getByTestId("cascade-archive-confirm-input"), "delete");
      expect(screen.getByTestId("cascade-archive-confirm-button")).not.toBeDisabled();
    });

    /** @scenario "An evaluator that other things depend on is deleted with the cascade" */
    it("takes the cascade and reports what else went with it", async () => {
      calls.cascadeArchive.mockReturnValue({
        archivedWorkflow: { id: "wf_1", name: "Relevancy workflow" },
      });
      const { host } = renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await userEvent.click(await screen.findByText("Delete"));
      await userEvent.type(screen.getByTestId("cascade-archive-confirm-input"), "delete");
      await userEvent.click(screen.getByTestId("cascade-archive-confirm-button"));

      expect(calls.cascadeArchive).toHaveBeenCalledWith({ id: "eval_1", projectId: "proj-1" });
      expect(calls.deleteEvaluator).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(host.successes.at(-1)).toEqual({
          title: "Evaluator deleted",
          description: "Also deleted: 1 workflow, 2 online evaluations",
        }),
      );
    });
  });
});

describe("given an evaluator nothing depends on", () => {
  describe("when its deletion is confirmed", () => {
    /** @scenario "An evaluator nothing depends on is deleted without the cascade" */
    it("takes the plain delete and never the cascade", async () => {
      const { host } = renderWithEvaluatorHost(<EvaluatorsScreen />);

      await userEvent.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await userEvent.click(await screen.findByText("Delete"));
      await userEvent.type(screen.getByTestId("cascade-archive-confirm-input"), "delete");
      await userEvent.click(screen.getByTestId("cascade-archive-confirm-button"));

      expect(calls.deleteEvaluator).toHaveBeenCalledWith({ id: "eval_1", projectId: "proj-1" });
      expect(calls.cascadeArchive).not.toHaveBeenCalled();
      expect(host.successes.at(-1)).toEqual({ title: "Evaluator deleted" });
    });
  });
});

describe("given a reader who may create in one project and not another", () => {
  describe("when the replicate dialog is opened", () => {
    /** @scenario "Replicating an evaluator offers every project, and refuses the closed ones" */
    it("offers both projects and refuses to replicate into the closed one", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithEvaluatorHost(<EvaluatorsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Answer relevancy/i }));
      await user.click(await screen.findByText("Replicate to another project"));

      // Replicate stays available; pressed with no project it names what is missing
      // and sends nothing.
      await user.click(screen.getByRole("button", { name: "Replicate" }));
      expect(calls.copyEvaluator).not.toHaveBeenCalled();
      expect(screen.getByText("Choose a project you can create evaluators in.")).toBeVisible();

      await user.click(screen.getByRole("combobox"));
      const refused = await screen.findAllByRole("option", {
        name: /Acme \/ Engineering \/ Batch/,
        hidden: true,
      });
      await user.click(refused.find((option) => option.tagName === "DIV")!);

      // Choosing a project the reader may not create in must leave the action
      // refused rather than send a copy the server would reject.
      await user.click(screen.getByRole("button", { name: "Replicate" }));
      expect(calls.copyEvaluator).not.toHaveBeenCalled();
      expect(screen.getByText("(no permission)")).toBeInTheDocument();

      await user.click(screen.getByRole("combobox"));
      const allowed = await screen.findAllByRole("option", {
        name: /Acme \/ Engineering \/ Web App/,
        hidden: true,
      });
      await user.click(allowed.find((option) => option.tagName === "DIV")!);

      await user.click(screen.getByRole("button", { name: "Replicate" }));
      expect(calls.copyEvaluator).toHaveBeenCalledOnce();
    });
  });
});
