/**
 * Turning the open trace into a scenario through Langy.
 * Spec: modules/trace/specs/trace-drawer-create-scenario.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const mocks = vi.hoisted(() => ({
  askLangy: vi.fn(),
  canAsk: true,
}));

vi.mock("../../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => true }),
}));
vi.mock("@langwatch/langy-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAskLangy: () => ({ canAsk: mocks.canAsk, ask: mocks.askLangy }),
}));
vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1", slug: "acme" } }),
}));
vi.mock("../../../../../../features/conversation/behavior/use-conversation-turns.ts", () => ({
  useConversationTurns: () => ({ data: undefined }),
}));
vi.mock("../../../../../../features/removal/behavior/use-trace-removal.ts", () => ({
  useCanRemoveTraces: () => false,
}));
vi.mock("../../../../../../features/trace-drawer/behavior/use-drawer-project-id.ts", () => ({
  useDrawerProjectId: () => "project-1",
}));
vi.mock("../../../../../../behavior/writes/use-trace-writes.ts", () => ({
  useTracePinRead: () => ({ data: undefined }),
  usePinTrace: () => ({ mutate: vi.fn(), isPending: false }),
  useUnpinTrace: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: vi.fn() } }));
vi.mock("../../../../errors/index.ts", () => ({ showErrorToast: vi.fn() }));

const { TraceOverflowMenu } = await import("../trace-overflow-menu.tsx");
const { SCENARIO_FROM_TRACE_QUESTION } = await import("../scenario-from-trace.ts");

const renderMenu = ({
  traceId = "trace-abcdef123456",
  readOnly = false,
}: { traceId?: string; readOnly?: boolean } = {}) =>
  renderWithDesignSystem(
    <TraceOverflowMenu
      traceId={traceId}
      conversationId={null}
      onCopyTraceId={vi.fn()}
      onFindSimilar={null}
      dejaViewHref={null}
      onOpenRawJson={vi.fn()}
      onShowShortcuts={vi.fn()}
      onAddToAnnotationQueue={vi.fn()}
      pinned={false}
      onTogglePinned={vi.fn()}
      readOnly={readOnly}
    />,
  );

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /more actions/i }));
  await screen.findByText("Copy trace ID");
};

const createScenarioItem = () => screen.queryByText("Create scenario from trace");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canAsk = true;
});

afterEach(cleanup);

describe("given a member with Langy reading a trace in the drawer", () => {
  /** @scenario "The actions menu offers to create a scenario from the trace" */
  it("offers the action right after adding the trace to a dataset", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);

    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    const datasetIndex = items.findIndex((text) => text?.includes("Add trace to dataset"));
    expect(items[datasetIndex + 1]).toContain("Create scenario from trace");
  });

  /** @scenario "Creating a scenario opens Langy with the trace and the request" */
  it("asks Langy to turn the trace into an agent test with the trace attached", async () => {
    const user = userEvent.setup();
    renderMenu({ traceId: "trace-abcdef123456" });
    await openMenu(user);

    await user.click(screen.getByText("Create scenario from trace"));

    expect(mocks.askLangy).toHaveBeenCalledTimes(1);
    const request = mocks.askLangy.mock.calls[0]?.[0];
    expect(request.question).toBe(SCENARIO_FROM_TRACE_QUESTION);
    expect(request.question).toMatch(/scenario/i);
    expect(request.context).toEqual([
      expect.objectContaining({ kind: "trace", ref: "trace-abcdef123456" }),
    ]);
  });
});

describe("given a member who cannot start a Langy conversation", () => {
  /** @scenario "A reader without Langy is not offered the action" */
  it("does not offer the action", async () => {
    mocks.canAsk = false;
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);

    expect(createScenarioItem()).not.toBeInTheDocument();
  });
});

describe("given a trace Langy could not read", () => {
  /** @scenario "A shared or sample trace is not offered the action" */
  it("does not offer the action on the public share page", async () => {
    const user = userEvent.setup();
    renderMenu({ readOnly: true });
    await openMenu(user);

    expect(createScenarioItem()).not.toBeInTheDocument();
  });

  /** @scenario "A shared or sample trace is not offered the action" */
  it("does not offer the action on a sample preview trace", async () => {
    const user = userEvent.setup();
    renderMenu({ traceId: "lw-preview-chat" });
    await openMenu(user);

    expect(createScenarioItem()).not.toBeInTheDocument();
  });
});
