/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const calls = vi.hoisted(() => ({
  create: vi.fn(),
  createWorkflow: vi.fn(async () => ({ workflow: { id: "workflow_1" } })),
  push: vi.fn(),
}));

const page = vi.hoisted(() => ({ hasUnsavedChanges: (): boolean => false }));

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
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ push: calls.push, replace: vi.fn(), query: {}, asPath: "/", isReady: true }),
}));
vi.mock("../../../behavior/evaluator-api.ts", () => ({
  evaluatorApi: {
    evaluations: {
      availableEvaluators: { useQuery: () => ({ data: undefined, isLoading: false }) },
    },
    modelProvider: {
      getResolvedDefault: { useQuery: () => ({ data: null, isLoading: false }) },
    },
    workflow: {
      create: { useMutation: () => ({ mutateAsync: calls.createWorkflow, isPending: false }) },
    },
  },
}));
vi.mock("@langwatch/evaluator-client", () => {
  type Options = { onSuccess?: (saved: unknown) => void };
  const save = (options: Options | undefined, input: Record<string, unknown>) => {
    calls.create(input);
    const saved = { id: "evaluator_1", ...input };
    options?.onSuccess?.(saved);
    return saved;
  };
  return {
    evaluatorClient: {
      useUtils: () => ({
        evaluators: { getAll: { invalidate: vi.fn() }, getById: { invalidate: vi.fn() } },
      }),
      evaluators: {
        getById: { useQuery: () => ({ data: undefined, isLoading: false }) },
        create: {
          useMutation: (options?: Options) => ({
            mutate: (input: Record<string, unknown>) => void save(options, input),
            mutateAsync: async (input: Record<string, unknown>) => save(options, input),
            isPending: false,
          }),
        },
        update: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      },
    },
  };
});

import { EvaluatorHostProvider } from "../../../model/evaluator-host.ts";
import NewEvaluatorScreen from "../new-evaluator.screen.tsx";
import { FakeEvaluatorHost, renderWithEvaluatorHost } from "./testing.tsx";

function openAt(query: Record<string, string> = {}) {
  const page = renderWithEvaluatorHost(
    <NewEvaluatorScreen />,
    new FakeEvaluatorHost({ query, hasEvaluatorPages: true }),
  );
  return page.host;
}

/** A host whose addresses are the browser's own, so Back is the real one. */
class BrowsingEvaluatorHost extends FakeEvaluatorHost {
  override navigate(to: string): void {
    super.navigate(to);
    window.history.pushState(null, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
}

function onAddressChange(changed: () => void) {
  window.addEventListener("popstate", changed);
  return () => window.removeEventListener("popstate", changed);
}

function NewEvaluatorAtAddress() {
  const search = useSyncExternalStore(onAddressChange, () => window.location.search);
  const query = Object.fromEntries(new URLSearchParams(search));
  return (
    <EvaluatorHostProvider value={new BrowsingEvaluatorHost({ query, hasEvaluatorPages: true })}>
      <NewEvaluatorScreen />
    </EvaluatorHostProvider>
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("the new evaluator page", () => {
  /** @scenario "A new evaluator goes from its category to its settings" */
  it("moves on in the address with each pick, and Back returns to the step before", async () => {
    const user = userEvent.setup();
    window.history.pushState(null, "", "/web-app/evaluators/new");
    renderWithEvaluatorHost(<NewEvaluatorAtAddress />);

    await user.click(screen.getByTestId("evaluator-category-quality"));
    expect(window.location.search).toBe("?category=quality");
    await user.click((await screen.findAllByTestId(/^evaluator-type-/))[0]!);
    expect(window.location.search).toMatch(/^\?category=quality&type=.+/);
    expect(await screen.findByTestId("evaluator-name-input")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New evaluator" })).toHaveAttribute(
      "href",
      "/web-app/evaluators/new",
    );

    window.history.back();
    expect((await screen.findAllByTestId(/^evaluator-type-/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("evaluator-name-input")).not.toBeInTheDocument();
    window.history.back();
    expect(await screen.findByTestId("evaluator-category-quality")).toBeInTheDocument();
  });

  it("goes to the code step from its category", async () => {
    const host = openAt();
    await userEvent.click(screen.getByTestId("evaluator-category-code"));
    expect(host.navigations).toEqual(["/web-app/evaluators/new?kind=code"]);
  });

  /** @scenario "Leaving a new evaluator that was started asks first" */
  it.each([
    [{ type: "langevals/exact_match" }, "save-evaluator-button"],
    [{ kind: "code" }, "save-code-evaluator"],
    [{ kind: "workflow" }, "save-evaluator-button"],
  ])("has something to lose from %o once it is named, until it is created", async (query, save) => {
    const user = userEvent.setup();
    openAt(query as Record<string, string>);
    const name = (await screen.findAllByRole("textbox"))[0]!;
    expect(page.hasUnsavedChanges()).toBe(false);
    await user.type(name, "Mine");
    await waitFor(() => expect(page.hasUnsavedChanges()).toBe(true));
    await user.click(screen.getByTestId(save));
    await waitFor(() => expect(calls.create).toHaveBeenCalled());
    await waitFor(() => expect(page.hasUnsavedChanges()).toBe(false));
  });

  /** @scenario "Creating a built-in evaluator opens its page" */
  it("creates a built-in evaluator under its name and opens its page", async () => {
    const user = userEvent.setup();
    const host = openAt({ type: "langevals/exact_match" });
    const name = await screen.findByTestId("evaluator-name-input");
    await waitFor(() => expect(name).toHaveValue("Exact Match Evaluator"));
    await user.clear(name);
    await user.type(name, "Same answer");
    await user.click(screen.getByTestId("save-evaluator-button"));

    expect(calls.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj-1", name: "Same answer" }),
    );
    expect(host.navigations).toEqual(["/web-app/evaluators/evaluator_1"]);
    expect(host.successes).toEqual([{ title: "Evaluator created" }]);
  });

  /** @scenario "Creating a code evaluator opens its page" */
  it("creates a code evaluator with its code and opens its page", async () => {
    const user = userEvent.setup();
    const host = openAt({ kind: "code" });
    await user.type(await screen.findByTestId("code-evaluator-name"), "Word count");
    await user.click(screen.getByTestId("save-code-evaluator"));

    await waitFor(() => expect(host.navigations).toEqual(["/web-app/evaluators/evaluator_1"]));
    expect(calls.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Word count",
        type: "code",
        config: expect.objectContaining({ code: expect.stringContaining("def __call__") }),
      }),
    );
  });

  /** @scenario "Creating a workflow evaluator opens the studio" */
  it("creates the workflow and its evaluator, then opens the studio", async () => {
    const user = userEvent.setup();
    openAt({ kind: "workflow" });
    await user.type(screen.getByPlaceholderText("Enter evaluator name"), "Answer relevance");
    await user.click(screen.getByTestId("save-evaluator-button"));

    await waitFor(() => expect(calls.push).toHaveBeenCalledWith("/web-app/studio/workflow_1"));
    expect(calls.createWorkflow).toHaveBeenCalled();
    expect(calls.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: "workflow", workflowId: "workflow_1" }),
    );
  });
});
