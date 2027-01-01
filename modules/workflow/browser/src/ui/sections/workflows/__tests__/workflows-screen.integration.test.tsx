/**
 * @vitest-environment jsdom
 * @see modules/model-provider/specs/saved-model-notice.feature
 */

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithWorkflowHost } from "../../../../testing.tsx";
import WorkflowsScreen from "../workflows-screen.tsx";

const { state } = vi.hoisted(() => ({
  state: {
    workflows: [] as Record<string, unknown>[],
    shuttingDown: [] as { workflowId: string; models: string[] }[],
    isLoading: false,
    related: {
      agents: [] as { id: string; name: string }[],
    },
    relatedLoading: false,
    evaluators: [] as { id: string; name: string; workflowId: string | null }[],
    monitors: [] as {
      id: string;
      name: string;
      evaluator: { id: string; workflowId: string | null; archivedAt: Date | null } | null;
    }[],
  },
}));

const calls = vi.hoisted(() => ({
  archive: vi.fn(),
  cascadeArchive: vi.fn(),
  syncFromSource: vi.fn(),
  invalidateAll: vi.fn(),
}));

vi.mock("../../../../behavior/workflow-api.ts", () => {
  const mutation = (spy: (input: unknown) => unknown) => ({
    useMutation: () => ({
      isPending: false,
      mutate: (
        input: unknown,
        perCall?: { onSuccess?: (result: unknown) => void; onError?: (error: unknown) => void },
      ) => {
        const result = spy(input);
        perCall?.onSuccess?.(result);
      },
      mutateAsync: async (input: unknown) => spy(input),
    }),
  });

  return {
    workflowApi: {
      useUtils: () => ({ workflow: { getAll: { invalidate: calls.invalidateAll } } }),
      workflow: {
        getAll: { useQuery: () => ({ data: state.workflows, isLoading: state.isLoading }) },
        getShuttingDownModels: { useQuery: () => ({ data: state.shuttingDown }) },
        getRelatedEntities: {
          useQuery: () => ({ data: state.related, isLoading: state.relatedLoading }),
        },
        getCopies: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
        archive: mutation(calls.archive),
        cascadeArchive: mutation(calls.cascadeArchive),
        syncFromSource: mutation(calls.syncFromSource),
        copy: mutation(vi.fn()),
        pushToCopies: mutation(vi.fn()),
        create: mutation(vi.fn()),
      },
    },
  };
});

vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    evaluators: {
      listByWorkflow: {
        useQuery: ({ workflowId }: { workflowId: string }) => ({
          data: state.evaluators
            .filter((evaluator) => evaluator.workflowId === workflowId)
            .map(({ id, name }) => ({ id, name })),
          isLoading: false,
        }),
      },
    },
  },
}));

vi.mock("@langwatch/monitor-client", () => ({
  monitorClient: {
    monitors: {
      getAllForProject: { useQuery: () => ({ data: state.monitors, isLoading: false }) },
    },
  },
}));

vi.mock("../../../../behavior/lent-model-provider.tsx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SavedModelNotice: ({ models }: { models: readonly string[] }) =>
    models.length > 0 ? <p>Notice for {models.join(", ")}</p> : null,
}));

const workflowRow = (overrides: Record<string, unknown> = {}) => ({
  id: "wf_1",
  projectId: "project-1",
  name: "Summarise support tickets",
  icon: "🧩",
  description: null,
  updatedAt: new Date("2026-09-01T10:00:00Z"),
  copiedFromWorkflowId: null,
  copiedFrom: null,
  _count: { copiedWorkflows: 0 },
  ...overrides,
});

describe("given the workflows library", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.workflows = [];
    state.shuttingDown = [];
    state.isLoading = false;
    state.related = { agents: [] };
    state.monitors = [];
    state.relatedLoading = false;
    state.evaluators = [];
  });
  afterEach(() => cleanup());

  describe("when the project has no workflows", () => {
    it("offers the first one rather than an empty grid", () => {
      renderWithWorkflowHost(<WorkflowsScreen />);

      expect(screen.getByText("No workflows yet")).toBeTruthy();
      expect(screen.getByRole("button", { name: /create your first workflow/i })).toBeTruthy();
    });
  });

  describe("when the project has workflows", () => {
    /** @scenario "The workflows list says it for the version that runs" */
    it("says on a card that a model the workflow runs shuts down", () => {
      state.workflows = [workflowRow(), workflowRow({ id: "wf_2", name: "Route" })];
      state.shuttingDown = [{ workflowId: "wf_1", models: ["openai/gpt-5.4-nano"] }];

      renderWithWorkflowHost(<WorkflowsScreen />);

      const card = screen.getByTestId("workflow-card-Summarise support tickets");
      expect(card.textContent).toContain("Notice for openai/gpt-5.4-nano");
      expect(screen.getAllByText(/^Notice for/)).toHaveLength(1);
    });

    it("lists them", () => {
      state.workflows = [
        workflowRow(),
        workflowRow({ id: "wf_2", name: "Route to the right team" }),
      ];

      renderWithWorkflowHost(<WorkflowsScreen />);

      expect(screen.getByText("Summarise support tickets")).toBeTruthy();
      expect(screen.getByText("Route to the right team")).toBeTruthy();
    });

    it("opens the studio for the workflow the reader clicked", async () => {
      const user = userEvent.setup();
      state.workflows = [workflowRow()];

      const { host } = renderWithWorkflowHost(<WorkflowsScreen />);
      await user.click(screen.getByRole("button", { name: "Summarise support tickets" }));

      expect(host.navigations).toEqual(["/my-project/studio/wf_1"]);
    });

    it("does not open the studio when the click landed in the row menu", async () => {
      const user = userEvent.setup();
      state.workflows = [workflowRow()];

      const { host } = renderWithWorkflowHost(<WorkflowsScreen />);
      await user.click(screen.getByRole("button", { name: /workflow actions/i }));

      expect(host.navigations).toEqual([]);
    });
  });

  describe("when a workflow with nothing bound to it is deleted", () => {
    it("takes the plain delete and never the cascade", async () => {
      const user = userEvent.setup();
      state.workflows = [workflowRow()];

      renderWithWorkflowHost(<WorkflowsScreen />);
      await user.click(screen.getByRole("button", { name: /workflow actions/i }));
      await user.click(await screen.findByText("Delete"));

      const confirm = await screen.findByTestId("cascade-archive-confirm-input");
      await user.type(confirm, "delete");
      await user.click(screen.getByTestId("cascade-archive-confirm-button"));

      await waitFor(() => expect(calls.archive).toHaveBeenCalledTimes(1));
      expect(calls.cascadeArchive).not.toHaveBeenCalled();
    });
  });

  describe("when a workflow with evaluators bound to it is deleted", () => {
    /** @scenario "The archive dialog names the evaluators the workflow backs" */
    it("names what goes with it before the reader confirms, and takes the cascade", async () => {
      const user = userEvent.setup();
      state.workflows = [workflowRow()];
      state.monitors = [
        {
          id: "mo_1",
          name: "Nightly relevance",
          evaluator: { id: "ev_1", workflowId: "wf_1", archivedAt: null },
        },
        {
          id: "mo_2",
          name: "Another workflow's monitor",
          evaluator: { id: "ev_2", workflowId: "wf_2", archivedAt: null },
        },
        {
          id: "mo_3",
          name: "Archived evaluator's monitor",
          evaluator: { id: "ev_3", workflowId: "wf_1", archivedAt: new Date("2026-09-28") },
        },
      ];
      state.evaluators = [
        { id: "ev_1", name: "Answer relevance", workflowId: "wf_1" },
        { id: "ev_2", name: "Another workflow's judge", workflowId: "wf_2" },
      ];
      calls.cascadeArchive.mockReturnValue({ archivedAgentsCount: 0 });

      const { host } = renderWithWorkflowHost(<WorkflowsScreen />);
      await user.click(screen.getByRole("button", { name: /workflow actions/i }));
      await user.click(await screen.findByText("Delete"));

      // The names, before the confirmation is possible.
      expect(await screen.findByText("Answer relevance")).toBeTruthy();
      expect(screen.getByText("Nightly relevance")).toBeTruthy();
      expect(screen.queryByText("Another workflow's judge")).toBeNull();
      expect(screen.queryByText("Another workflow's monitor")).toBeNull();
      expect(screen.queryByText("Archived evaluator's monitor")).toBeNull();

      const confirm = screen.getByTestId("cascade-archive-confirm-input");
      await user.type(confirm, "delete");
      await user.click(screen.getByTestId("cascade-archive-confirm-button"));

      await waitFor(() => expect(calls.cascadeArchive).toHaveBeenCalledTimes(1));
      expect(calls.archive).not.toHaveBeenCalled();
      expect(host.successes[0]?.description).toContain("1 evaluator");
      expect(host.successes[0]?.description).toContain("1 online evaluation");
    });
  });

  describe("when a replicated workflow is updated from its source", () => {
    it("reports the update through the host rather than composing its own toast", async () => {
      const user = userEvent.setup();
      state.workflows = [
        workflowRow({
          copiedFromWorkflowId: "wf_source",
          copiedFrom: {
            id: "wf_source",
            name: "Summarise support tickets",
            projectId: "project-2",
            project: {
              id: "project-2",
              name: "Support",
              team: { id: "t1", name: "Platform", organization: { id: "o1", name: "Acme" } },
            },
          },
        }),
      ];

      const { host } = renderWithWorkflowHost(<WorkflowsScreen />);
      await user.click(screen.getByRole("button", { name: /workflow actions/i }));
      await user.click(await screen.findByText("Update from source"));

      await waitFor(() => expect(calls.syncFromSource).toHaveBeenCalledTimes(1));
      expect(host.successes[0]?.title).toBe("Workflow updated");
    });
  });
});
