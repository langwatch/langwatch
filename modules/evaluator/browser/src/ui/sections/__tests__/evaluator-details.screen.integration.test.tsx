/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const calls = vi.hoisted(() => ({
  update: vi.fn(),
  assignLabel: vi.fn(async (input: unknown) => input),
  readVersionsAgain: vi.fn(),
}));
const page = vi.hoisted(() => ({ hasUnsavedChanges: (): boolean => false }));
const saved = vi.hoisted(() => ({ evaluator: undefined as unknown }));

vi.mock("@langwatch/browser-host/unsaved-changes-guard", () => ({
  UnsavedChangesGuard: ({ hasUnsavedChanges }: { hasUnsavedChanges: () => boolean }) => {
    page.hasUnsavedChanges = hasUnsavedChanges;
    return null;
  },
}));
vi.mock("@langwatch/browser-host/link", () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "web-app" } }),
}));
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: vi.fn(), canGoBack: false, goBack: vi.fn() }),
  useDrawerParams: () => ({}),
  getComplexProps: () => ({}),
  getFlowCallbacks: () => undefined,
}));
vi.mock("@langwatch/browser-host/toaster", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toaster: { create: vi.fn() },
}));
vi.mock("../evaluators/evaluator-code-editor.tsx", () => ({
  EvaluatorCodeEditor: ({ code }: { code: string }) => <div data-testid="code-editor">{code}</div>,
}));
vi.mock("../../../behavior/use-new-judge-fallback-model.ts", () => ({
  useNewJudgeFallbackModel: () => ({ fallbackModel: "openai/gpt-5", isLoading: false }),
}));
vi.mock("../../../behavior/evaluator-api.ts", () => ({
  evaluatorApi: {
    modelProvider: {
      getResolvedDefault: { useQuery: () => ({ data: null, isLoading: false }) },
    },
  },
}));
vi.mock("@langwatch/evaluator-client", () => {
  type Options = { onSuccess?: (saved: unknown) => void };
  const read = (invalidate: () => void = vi.fn()) => ({ invalidate });
  const row = (version: number, labels: string[]) => ({
    id: `version_${version}`,
    version,
    name: "Same answer",
    commitMessage: null,
    author: { id: "user_1", name: "Ada", email: "ada@example.com" },
    createdAt: new Date("2026-08-01T00:00:00Z"),
    labels,
  });
  const versions = {
    versions: [row(2, []), row(1, ["production"])],
    labels: [{ label: "production", versionId: "version_1", version: 1 }],
    availableLabels: ["production", "staging"],
  };
  const activity = [
    {
      id: "log_1",
      action: "evaluators.update",
      user: { name: "Grace" },
      createdAt: new Date("2026-08-01T00:00:00Z"),
    },
  ];
  const update = (options?: Options) => (input: Record<string, unknown>) => {
    calls.update(input);
    const next = { ...(saved.evaluator as object), ...input };
    options?.onSuccess?.(next);
    return next;
  };
  return {
    evaluatorClient: {
      useUtils: () => ({
        evaluators: {
          getAll: read(),
          getById: read(),
          getHistory: read(),
          listVersions: read(calls.readVersionsAgain),
        },
      }),
      evaluators: {
        getById: {
          useQuery: () => ({ data: saved.evaluator, isLoading: false, isError: false }),
        },
        getHistory: { useQuery: () => ({ data: activity, isLoading: false, isError: false }) },
        listVersions: { useQuery: () => ({ data: versions, isLoading: false, isError: false }) },
        create: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
        update: {
          useMutation: (options?: Options) => ({
            mutate: (input: Record<string, unknown>, own?: Options) => {
              const next = update(options)(input);
              own?.onSuccess?.(next);
            },
            mutateAsync: async (input: Record<string, unknown>) => update(options)(input),
            isPending: false,
          }),
        },
        assignLabel: { useMutation: () => ({ mutateAsync: calls.assignLabel, isPending: false }) },
        removeLabel: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      },
    },
  };
});

import EvaluatorDetailsScreen from "../evaluator-details.screen.tsx";
import { FakeEvaluatorHost, renderWithEvaluatorHost } from "./testing.tsx";

const builtIn = {
  id: "evaluator_1",
  projectId: "proj-1",
  name: "Same answer",
  type: "evaluator",
  config: { evaluatorType: "langevals/exact_match", settings: {} },
};
const code = {
  id: "evaluator_2",
  projectId: "proj-1",
  name: "Word count",
  type: "code",
  config: {
    code: "class Code:\n  def __call__(self, output: str):\n    return {'passed': True}",
    inputs: [{ identifier: "output", type: "str" }],
    outputs: [{ identifier: "passed", type: "bool" }],
  },
};

function open(evaluator: { id: string } | null) {
  saved.evaluator = evaluator;
  const page = renderWithEvaluatorHost(
    <EvaluatorDetailsScreen />,
    new FakeEvaluatorHost({
      params: { evaluatorId: evaluator?.id ?? "gone" },
      hasEvaluatorPages: true,
    }),
  );
  return page.host;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function rename(user: ReturnType<typeof userEvent.setup>) {
  const name = await screen.findByTestId("evaluator-name-input");
  await waitFor(() => expect(name).toHaveValue("Same answer"));
  await user.clear(name);
  await user.type(name, "Same words");
}

describe("an evaluator's page", () => {
  /** @scenario "An evaluator's page saves its settings and stays open" */
  it("updates the evaluator, says so and reads the versions again", async () => {
    const user = userEvent.setup();
    const host = open(builtIn);
    await rename(user);
    await user.click(screen.getByTestId("save-evaluator-button"));

    expect(calls.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "evaluator_1", name: "Same words" }),
    );
    expect(host.successes).toEqual([{ title: "Evaluator saved" }]);
    expect(calls.readVersionsAgain).toHaveBeenCalled();
    expect(host.navigations).toEqual([]);
  });

  /** @scenario "A code evaluator's page edits its code" */
  it("shows the saved code and updates that evaluator", async () => {
    const user = userEvent.setup();
    const host = open(code);
    expect(await screen.findByTestId("code-editor")).toHaveTextContent("return {'passed': True}");
    const name = screen.getByTestId("code-evaluator-name");
    expect(name).toHaveValue("Word count");
    await user.type(name, "s");
    await user.click(screen.getByTestId("save-code-evaluator"));

    await waitFor(() =>
      expect(calls.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: "evaluator_2", name: "Word counts" }),
      ),
    );
    expect(host.navigations).toEqual([]);
  });

  /** @scenario "An evaluator's page shows its versions and activity" */
  it("lists versions, labels and who changed it, and deploys a label", async () => {
    const user = userEvent.setup();
    open(builtIn);
    const history = screen.getByTestId("evaluator-page-history");
    expect(within(history).getByText("v2")).toBeInTheDocument();
    expect(within(history).getByText("production")).toBeInTheDocument();
    expect(within(history).getByText(/^Grace ·/)).toBeInTheDocument();

    await user.click(within(history).getByRole("button", { name: "Deploy" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getAllByRole("combobox")[1]!);
    await user.click(await screen.findByRole("option", { name: /v2/ }));
    await user.click(screen.getByTestId("evaluator-deploy-save"));
    await waitFor(() =>
      expect(calls.assignLabel).toHaveBeenCalledWith({
        projectId: "proj-1",
        evaluatorId: "evaluator_1",
        label: "staging",
        version: 2,
      }),
    );
  });

  /** @scenario "Leaving an evaluator with unsaved changes asks first" */
  it("has something to lose from a change until it is saved", async () => {
    const user = userEvent.setup();
    const host = open(builtIn);
    await screen.findByTestId("evaluator-name-input");
    expect(page.hasUnsavedChanges()).toBe(false);
    await rename(user);
    await waitFor(() => expect(page.hasUnsavedChanges()).toBe(true));
    await user.click(screen.getByTestId("save-evaluator-button"));
    await waitFor(() => expect(page.hasUnsavedChanges()).toBe(false));

    await user.click(screen.getByTestId("evaluator-page-cancel"));
    expect(host.navigations).toEqual(["/web-app/evaluators"]);
  });

  /** @scenario "Leaving an evaluator with unsaved changes asks first" */
  it("does the same for a code evaluator", async () => {
    const user = userEvent.setup();
    open(code);
    const name = await screen.findByTestId("code-evaluator-name");
    expect(page.hasUnsavedChanges()).toBe(false);
    await user.type(name, "s");
    expect(page.hasUnsavedChanges()).toBe(true);
    await user.click(screen.getByTestId("save-code-evaluator"));
    await waitFor(() => expect(page.hasUnsavedChanges()).toBe(false));
  });

  /** @scenario "The page of an evaluator the project does not have says so" */
  it("says the evaluator does not exist and leads back to the list", async () => {
    const host = open(null);
    await userEvent.click(
      within(screen.getByTestId("evaluator-page-missing")).getByRole("button", {
        name: "See all evaluators",
      }),
    );
    expect(host.navigations).toEqual(["/web-app/evaluators"]);
  });
});
