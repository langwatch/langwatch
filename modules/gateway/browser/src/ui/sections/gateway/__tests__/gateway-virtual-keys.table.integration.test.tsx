/**
 * @vitest-environment jsdom
 * Tests ROUTING (policy/fallback/null) and SPENT THIS MONTH bar presence and label, and n/a
 * for a key the month spend leaves out.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { cleanup, screen, within } from "@testing-library/react";
import type React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../../testing.tsx";

vi.mock("../../../../ui/sections/gateway-layout.tsx", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

// The drawers each open their own queries; the table is what is under test.
vi.mock("../../../../features/virtual-keys/ui/sections/virtual-key-create-drawer.tsx", () => ({
  VirtualKeyCreateDrawer: () => null,
}));
vi.mock("../../../../features/virtual-keys/ui/sections/virtual-key-edit-drawer.tsx", () => ({
  VirtualKeyEditDrawer: () => null,
}));
vi.mock("../../../../features/virtual-keys/ui/sections/virtual-key-secret-reveal.tsx", () => ({
  VirtualKeySecretReveal: () => null,
}));

const NOW = new Date("2026-03-10T21:00:00.000Z");

function key(overrides: Record<string, unknown>) {
  return {
    id: "vk-1",
    name: "key",
    description: null,
    displayPrefix: "vk-lw-abc",
    status: "active",
    scopes: [],
    config: {},
    routingMode: "NONE",
    routingPolicyId: null,
    principalUserId: null,
    principalUser: null,
    lastUsedAt: null,
    ...overrides,
  };
}

const KEYS = [
  key({ id: "vk-none", name: "no-fallback-key" }),
  key({ id: "vk-all", name: "fallback-key", routingMode: "FALLBACK_ALL" }),
  key({
    id: "vk-policy",
    name: "policy-key",
    routingMode: "POLICY",
    routingPolicyId: "rp-1",
  }),
  // Listed, but another member's personal key: the month spend has no entry for it.
  key({ id: "vk-hidden", name: "hidden-spend-key" }),
];

const SPEND = [
  {
    virtualKeyId: "vk-none",
    spentUsd: "2.50",
    requests: 12,
    budget: {
      budgetId: "bdg-1",
      window: "DAY",
      limitUsd: "1.000000",
      periodSpentUsd: "0.500000",
      // 3 hours after the frozen clock.
      resetsAt: "2026-03-11T00:00:00.000Z",
    },
  },
  { virtualKeyId: "vk-all", spentUsd: "0", requests: 0, budget: null },
  { virtualKeyId: "vk-policy", spentUsd: "0", requests: 0, budget: null },
];

vi.mock("../../../../behavior/gateway-api.ts", () => ({
  api: {
    useUtils: () => ({
      virtualKeys: { list: { invalidate: vi.fn() } },
    }),
    virtualKeys: {
      list: {
        useQuery: () => ({
          data: KEYS,
          isLoading: false,
          isError: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      spendThisMonth: {
        useQuery: () => ({
          data: SPEND,
          isLoading: false,
          isError: false,
          error: null,
        }),
      },
      rotate: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      revoke: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
    routingPolicy: {
      list: {
        useQuery: () => ({
          data: [{ id: "rp-1", name: "EU only" }],
          isLoading: false,
        }),
      },
    },
  },
}));

/** An organization with nothing under it: the table is about the keys. */
const host = fakeGatewayHost({
  permissions: ["virtualKeys:manage"],
  organization: { id: "org-1", name: "ACME", slug: "acme", teams: [] },
  project: null,
});

import VirtualKeysPage from "../gateway-virtual-keys.screen.tsx";

function renderPage() {
  return renderWithGatewayHost(<VirtualKeysPage />, { host });
}

function rowFor(name: string): HTMLElement {
  const cell = screen.getByRole("link", { name });
  const row = cell.closest("tr");
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe("virtual keys table", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  describe("when the routing column renders", () => {
    /** @scenario "Virtual key list Routing column states its three modes" */
    it("renders the null glyph when the key falls back nowhere", () => {
      renderPage();
      expect(within(rowFor("no-fallback-key")).getByText("—")).toBeVisible();
      expect(screen.queryByText("no fallback")).not.toBeInTheDocument();
    });

    /** @scenario "Virtual key list Routing column states its three modes" */
    it("renders a bare 'fallback' when the key falls back to any provider", () => {
      renderPage();
      expect(within(rowFor("fallback-key")).getByText("fallback")).toBeInTheDocument();
      expect(screen.queryByText("fallback: all providers")).not.toBeInTheDocument();
    });

    /** @scenario "Virtual key list Routing column states its three modes" */
    it("keeps naming the policy when one is pinned", () => {
      renderPage();
      expect(within(rowFor("policy-key")).getByText("EU only")).toBeVisible();
    });
  });

  describe("when the spend column renders", () => {
    /** @scenario "Virtual key list shows a key's own budget under its month spend" */
    it("draws a period bar for a key with a budget of its own", () => {
      renderPage();
      const bar = within(screen.getByTestId("vk-budget-bar-vk-none")).getByRole("progressbar");
      expect(bar).toHaveAttribute("value", "0.5");
      expect(bar).toHaveAttribute("max", "1");
      // Amounts go through the shared gateway money formatter, the same
      // one the month total above the bar uses, so one number is never
      // written two ways inside one cell.
      expect(bar).toHaveAccessibleName("$0.5 of $1.00 daily budget, resets in about 3 hours");
    });

    /** @scenario "Virtual key list shows a key's own budget under its month spend" */
    it("still shows the month total next to the bar", () => {
      renderPage();
      expect(within(rowFor("no-fallback-key")).getByText("$2.50")).toBeInTheDocument();
    });

    /** @scenario "The virtual key list's month spend leaves out another member's personal key" */
    it("shows n/a, never $0.00, for a key the month spend leaves out", () => {
      renderPage();
      const cell = screen.getByTestId("vk-spend-vk-hidden");
      expect(cell).toHaveTextContent("n/a");
      expect(cell).not.toHaveTextContent("$0.00");
    });

    /** @scenario "Virtual key list shows a key's own budget under its month spend" */
    it("draws no bar, and reserves no space, for a key with no budget", () => {
      renderPage();
      expect(screen.queryByTestId("vk-budget-bar-vk-all")).not.toBeInTheDocument();
      expect(screen.queryByTestId("vk-budget-bar-vk-policy")).not.toBeInTheDocument();
    });
  });
});
