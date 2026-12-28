/**
 * @vitest-environment jsdom
 * Creating a workflow evaluator creates TWO things, either of which can
 * be over its plan's limit. This proves the drawer's half: which limit
 * it hits first, and that it adds nothing atop an answered refusal.
 * @see specs/licensing/enforcement-resources.feature
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import "@testing-library/jest-dom/vitest";
import { markHandledGlobally } from "@langwatch/browser-host/errors";
import { setUiFeedbackHost } from "@langwatch/browser-host/toaster";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { StudioWorkflow } from "@langwatch/workflow-contract";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  createWorkflow: vi.fn(),
  createEvaluator: vi.fn(),
  push: vi.fn(),
}));
const flow = vi.hoisted(() => ({ callbacks: {} as Record<string, unknown> }));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    closeDrawer: vi.fn(),
    openDrawer: vi.fn(),
    drawerOpen: () => false,
    canGoBack: false,
    goBack: vi.fn(),
  }),
  getComplexProps: () => ({}),
  getFlowCallbacks: () => flow.callbacks,
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project-1", slug: "project-1" },
    organization: { id: "org-1" },
    team: null,
  }),
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ push: calls.push, replace: vi.fn(), query: {}, asPath: "/", isReady: true }),
}));

vi.mock("../../../../behavior/evaluator-api.ts", () => ({
  evaluatorApi: {
    useUtils: () => ({ evaluators: { getAll: { invalidate: vi.fn() } } }),
    workflow: {
      create: { useMutation: () => ({ mutateAsync: calls.createWorkflow, isPending: false }) },
    },
  },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    useUtils: () => ({ evaluators: { getAll: { invalidate: vi.fn() } } }),
    evaluators: {
      create: {
        useMutation: (options?: { onSuccess?: (evaluator: unknown) => void }) => ({
          mutateAsync: async (input: unknown) => {
            const evaluator = await calls.createEvaluator(input);
            options?.onSuccess?.(evaluator);
            return evaluator;
          },
          isPending: false,
        }),
      },
    },
  },
}));

const { WorkflowSelectorForEvaluatorDrawer } =
  await import("../workflow-selector-for-evaluator-drawer.tsx");

/** A limit refusal the licence interceptor has already answered. */
const answeredLimitRefusal = (limitType: string) => async () => {
  const error = new Error("Refused");
  (error as { data?: unknown }).data = {
    code: "FORBIDDEN",
    httpStatus: 403,
    cause: { limitType, current: 3, max: 3 },
  };
  markHandledGlobally(error);
  throw error;
};

const toasts: string[] = [];

const renderDrawer = () =>
  renderWithDesignSystem(<WorkflowSelectorForEvaluatorDrawer open={true} onClose={vi.fn()} />);

const submit = () => {
  fireEvent.change(screen.getByPlaceholderText("Enter evaluator name"), {
    target: { value: "Answer relevance" },
  });
  const buttons = screen.getAllByRole("button", { name: "Create & Open Editor" });
  fireEvent.click(buttons[buttons.length - 1]!);
};

beforeEach(() => {
  toasts.length = 0;
  setUiFeedbackHost({
    succeeded: () => undefined,
    warned: () => undefined,
    informed: () => undefined,
    failed: (failure) => void toasts.push(failure.fallbackTitle ?? ""),
  });
  calls.createWorkflow.mockResolvedValue({ workflow: { id: "workflow-1" } });
  calls.createEvaluator.mockResolvedValue({
    id: "evaluator-1",
    name: "Answer relevance",
    workflowId: "workflow-1",
  });
});

afterEach(() => {
  setUiFeedbackHost(void 0);
  vi.clearAllMocks();
  cleanup();
});

describe("creating a workflow evaluator", () => {
  describe("given the organization is already at its workflow limit", () => {
    beforeEach(async () => {
      calls.createWorkflow.mockImplementation(answeredLimitRefusal("workflows"));
      renderDrawer();
      submit();
    });

    /** @scenario "Creating workflow evaluator checks workflows limit first" */
    it("stops at the workflow and never reaches the evaluator", async () => {
      await waitFor(() => expect(calls.createWorkflow).toHaveBeenCalled());
      expect(calls.createEvaluator).not.toHaveBeenCalled();
      expect(toasts).toEqual([]);
    });

    /** @scenario "Workflow evaluator creation error toast suppressed when license modal shown" */
    it("adds no toast of its own to the refusal the licence handler answered", async () => {
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: "Create & Open Editor" }).at(-1),
        ).toBeEnabled(),
      );
      expect(toasts).not.toContain("Couldn't create workflow evaluator");
    });
  });

  describe("given the workflow limit allows but the evaluator limit does not", () => {
    /** @scenario "Creating workflow evaluator checks evaluators limit second" */
    it("creates the workflow, then stops at the evaluator", async () => {
      calls.createEvaluator.mockImplementation(answeredLimitRefusal("evaluators"));

      renderDrawer();
      submit();

      await waitFor(() => expect(calls.createEvaluator).toHaveBeenCalled());
      expect(calls.createWorkflow).toHaveBeenCalled();
      expect(toasts).toEqual([]);
    });
  });

  describe("given both limits allow", () => {
    /** @scenario "Creating workflow evaluator succeeds when both limits allow" */
    it("creates the workflow and the evaluator, and opens the studio on it", async () => {
      renderDrawer();
      submit();

      await waitFor(() => expect(calls.createEvaluator).toHaveBeenCalled());
      expect(calls.createWorkflow).toHaveBeenCalled();
      expect(calls.push).toHaveBeenCalledWith("/project-1/studio/workflow-1");
      expect(toasts).toEqual([]);
    });
  });

  describe("given the screen that opened it takes over once it is created", () => {
    /** @scenario "A workflow evaluator created from the editor does not leave it" */
    it("hands the evaluator over and does not open the studio", async () => {
      const onCreated = vi.fn();
      flow.callbacks = { onCreated };
      renderDrawer();
      fireEvent.change(screen.getByPlaceholderText("Enter evaluator name"), {
        target: { value: "Answer relevance" },
      });
      fireEvent.click(screen.getAllByRole("button", { name: "Create evaluator" }).at(-1)!);

      await waitFor(() =>
        expect(onCreated).toHaveBeenCalledWith({
          id: "evaluator-1",
          name: "Answer relevance",
          workflowId: "workflow-1",
        }),
      );
      expect(calls.push).not.toHaveBeenCalled();
      flow.callbacks = {};
    });

    /** @scenario "A new workflow evaluator reads what the query selects" */
    it.each([
      { inputs: ["input", "output"], judged: "output" },
      { inputs: ["order_total"], judged: "order_total" },
      { inputs: [], judged: "question" },
    ])("starts the workflow on $inputs, judging $judged", async ({ inputs, judged }) => {
      flow.callbacks = { onCreated: vi.fn(), readInputs: () => inputs };
      renderDrawer();
      fireEvent.change(screen.getByPlaceholderText("Enter evaluator name"), {
        target: { value: "Answer relevance" },
      });
      fireEvent.click(screen.getAllByRole("button", { name: "Create evaluator" }).at(-1)!);
      await waitFor(() => expect(calls.createWorkflow).toHaveBeenCalled());
      flow.callbacks = {};

      const { dsl } = calls.createWorkflow.mock.calls[0]![0] as { dsl: StudioWorkflow };
      const entry = dsl.nodes.find((node) => node.type === "entry")!;
      const names = entry.data.outputs?.map((output) => output.identifier);
      expect(names).toEqual(inputs.length > 0 ? inputs : ["question"]);
      const read = dsl.edges.filter((edge) => edge.source === entry.id);
      expect(read.map((edge) => edge.sourceHandle)).toEqual([`outputs.${judged}`]);
    });
  });

  describe("given the refusal has nothing to do with the licence", () => {
    it("reports it to the reader, because nothing else did", async () => {
      calls.createWorkflow.mockRejectedValue(new Error("network down"));

      renderDrawer();
      submit();

      await waitFor(() => expect(toasts).toEqual(["Couldn't create workflow evaluator"]));
    });
  });
});
