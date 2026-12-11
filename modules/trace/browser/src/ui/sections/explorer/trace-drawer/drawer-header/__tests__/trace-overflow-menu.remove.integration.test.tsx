/**
 * The trace menu's remove actions: open to an admin, greyed out with who can act for a member.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { type TraceHostApi, TraceHostProvider } from "../../../../../../behavior/trace-host.ts";

vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("../../../../../../__tests__/window-location-router.ts")).windowLocationRouter,
}));

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));

vi.mock("../../../../../../features/conversation/behavior/use-conversation-turns.ts", () => ({
  useConversationTurns: () => ({ data: undefined }),
}));

vi.mock("../../../../../../behavior/trace-api.ts", async () => {
  const { createApiFixture: fixture } = await import("@langwatch/test-harness/api-fixture");
  const idle = { useMutation: () => ({ mutate: vi.fn(), isPending: false }) };
  return {
    api: fixture({
      useUtils: () => ({ pinnedTrace: { getPin: { invalidate: vi.fn() } } }),
      pinnedTrace: fixture({
        getPin: { useQuery: () => ({ data: undefined }) },
        pin: idle,
        unpin: idle,
      }),
    }),
  };
});

const { TraceOverflowMenu } = await import("../trace-overflow-menu.tsx");

function hostFor({ canRemove }: { canRemove: boolean }): TraceHostApi {
  return createApiFixture<TraceHostApi>(
    {
      hasPermission: (permission: string) => (permission === "traces:delete" ? canRemove : true),
      isLoading: () => false,
      project: () => ({ id: "project-support", slug: "support-agent", name: "support-agent" }),
      organization: () => ({ id: "org-acme", name: "ACME" }),
      team: () => undefined,
      organizationRole: () => "MEMBER",
    },
    "TraceHostApi fixture",
  );
}

function renderMenu({ canRemove }: { canRemove: boolean }) {
  renderWithDesignSystem(
    <TraceHostProvider value={hostFor({ canRemove })}>
      <TraceOverflowMenu
        traceId="trace-1"
        conversationId={null}
        onCopyTraceId={vi.fn()}
        onFindSimilar={null}
        dejaViewHref={null}
        onOpenRawJson={vi.fn()}
        onShowShortcuts={vi.fn()}
        onAddToAnnotationQueue={vi.fn()}
        pinned={false}
        onTogglePinned={vi.fn()}
      />
    </TraceHostProvider>,
  );
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /more actions/i }));
  await screen.findByText("Copy trace ID");
};

const item = (name: string) => screen.getByText(name).closest("[role='menuitem']");

afterEach(cleanup);

describe("given Ben, a member, opens the More actions menu of a trace", () => {
  /** @scenario "A member sees the remove actions greyed out with who can do it" */
  it("shows Archive trace and Delete forever (GDPR) disabled, with who can remove traces", async () => {
    const user = userEvent.setup();
    renderMenu({ canRemove: false });
    await openMenu(user);

    expect(item("Archive trace")).toHaveAttribute("data-disabled");
    expect(item("Delete forever (GDPR)...")).toHaveAttribute("data-disabled");
    expect(screen.getByText("Only project admins can remove traces.")).toBeInTheDocument();
  });
});

describe("given Ana, an admin, opens the More actions menu of a trace", () => {
  it("offers both remove actions with no member line", async () => {
    const user = userEvent.setup();
    renderMenu({ canRemove: true });
    await openMenu(user);

    expect(item("Archive trace")).not.toHaveAttribute("data-disabled");
    expect(screen.queryByText("Only project admins can remove traces.")).not.toBeInTheDocument();
  });
});
