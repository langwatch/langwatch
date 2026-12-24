/**
 * @vitest-environment jsdom
 * Edit drawer's sharp edges: routing survival, budget archiving, no duplicate presentation.
 * Spec: specs/ai-gateway/virtual-key-creation.feature
 */
import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import type { Instant } from "@langwatch/time";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";
import {
  type VirtualKeyDetail,
  VirtualKeyEditDrawer,
} from "../ui/sections/virtual-key-edit-drawer.tsx";

const ORG_ID = "org-acme";
const TEAM_ID = "team-platform";
const PROJECT_ID = "project-web-app";
const VK_ID = "vk-legacy";

type ApplicableBudget = {
  id: string;
  name: string;
  scopeType: string;
  scopeId: string;
  scopeLabel: string;
  window: string;
  limitUsd: string;
  spentUsd: string;
  onBreach: string;
  timezone: string | null;
  providerKey: string | null;
  providerLabel: string | null;
  isPerMember: boolean;
  managedByVirtualKeyId: string | null;
};

const { updateMutateAsync, applicableBudgetsData } = vi.hoisted(() => ({
  updateMutateAsync: vi.fn(),
  applicableBudgetsData: { rows: [] as ApplicableBudget[] },
}));

vi.mock("../../../behavior/gateway-api.ts", () => ({
  api: {
    useUtils: () => ({
      virtualKeys: {
        list: { invalidate: async () => undefined },
        applicableBudgets: { invalidate: async () => undefined },
      },
    }),
    virtualKeys: {
      update: {
        useMutation: () => ({
          mutateAsync: updateMutateAsync,
          isPending: false,
        }),
      },
      applicableBudgets: {
        useQuery: (_input: unknown, opts?: { enabled?: boolean }) => ({
          data: opts?.enabled === false ? undefined : applicableBudgetsData.rows,
        }),
      },
    },
    modelProvider: {
      listAllForOrganizationForFrontend: {
        useQuery: () => ({
          data: [
            {
              id: "mp-openai",
              name: "OpenAI",
              provider: "openai",
              enabled: true,
              scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG_ID }],
              models: ["gpt-6-luna", "gpt-6-sol"],
            },
            {
              id: "mp-anthropic",
              name: "Anthropic",
              provider: "anthropic",
              enabled: true,
              scopes: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }],
              models: ["claude-sonnet-5-5"],
            },
          ],
          isLoading: false,
        }),
      },
    },
    routingPolicy: {
      list: {
        useQuery: () => ({
          data: [{ id: "policy-eu", name: "EU providers only" }],
        }),
      },
    },
  },
}));

/** One organization, one team, one project, and an admin looking at it. */
const host = fakeGatewayHost({
  permissions: ["organization:manage"],
  organization: {
    id: ORG_ID,
    name: "ACME",
    slug: "acme",
    teams: [
      {
        id: TEAM_ID,
        name: "platform",
        projects: [{ id: PROJECT_ID, name: "web-app", slug: "web-app", teamId: TEAM_ID }],
      },
    ],
  },
});

const baseVk: VirtualKeyDetail = {
  id: VK_ID,
  organizationId: ORG_ID,
  name: "legacy-key",
  description: null,
  status: "active" as const,
  scopes: [{ scopeType: "PROJECT" as const, scopeId: PROJECT_ID }],
  routingPolicyId: null as string | null,
  routingMode: "FALLBACK_ALL" as "NONE" | "FALLBACK_ALL" | "POLICY",
  principalUserId: null,
  principalUser: null,
  config: {},
  purpose: "user",
  displayPrefix: "vk-lw-abc",
  traceProjectId: null,
  traceProjectArchived: false,
  externalId: null,
  metadata: {},
  revision: "1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
  expiresAt: null,
  providerCredential: null,
};

const renderDrawer = (
  vk: Partial<typeof baseVk> & Record<string, any> = {},
  flags: Record<string, boolean> = { release_langwatch_models_api: true },
) =>
  renderWithGatewayHost(
    <UiHostServiceProvider
      value={
        new Map([[UiFlagsService.name, { flag: ({ name }: { name: string }) => flags[name] }]])
      }
    >
      <VirtualKeyEditDrawer
        organizationId={ORG_ID}
        vk={{ ...baseVk, ...vk }}
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    </UiHostServiceProvider>,
    { host },
  );

const lastUpdateInput = (): Record<string, any> => {
  const call = updateMutateAsync.mock.calls.at(-1);
  if (!call) throw new Error("update was never called");
  return call[0] as Record<string, any>;
};

const save = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(updateMutateAsync).toHaveBeenCalled());
};

const ownBudgetRow = (overrides: Partial<ApplicableBudget> = {}): ApplicableBudget => ({
  id: "budget-own",
  name: "legacy-key budget",
  scopeType: "VIRTUAL_KEY",
  scopeId: VK_ID,
  scopeLabel: "legacy-key",
  window: "DAY",
  limitUsd: "5.000000",
  spentUsd: "1.25",
  onBreach: "BLOCK",
  timezone: "Europe/Amsterdam",
  providerKey: null,
  providerLabel: null,
  isPerMember: false,
  // The row the drawer's own field manages; the seeding effect finds it
  // by this linkage, never by shape.
  managedByVirtualKeyId: VK_ID,
  ...overrides,
});

describe("given the edit drawer for an existing key", () => {
  beforeEach(() => {
    updateMutateAsync.mockReset();
    updateMutateAsync.mockResolvedValue({ id: VK_ID });
    applicableBudgetsData.rows = [];
  });

  afterEach(() => cleanup());

  describe("when the name is cleared and Save changes is pressed", () => {
    it("keeps Save enabled, names the problem, focuses the name and sends nothing", async () => {
      renderDrawer();
      const nameField = screen.getByDisplayValue("legacy-key");
      await userEvent.clear(nameField);
      const saveButton = screen.getByRole("button", { name: "Save changes" });
      expect(saveButton).toHaveProperty("disabled", false);

      await userEvent.click(saveButton);

      expect(screen.getAllByText("Name is required.").length).toBeGreaterThan(0);
      expect(document.activeElement).toBe(nameField);
      expect(updateMutateAsync).not.toHaveBeenCalled();
    });
  });

  describe("when the key predates the routing choice and was pinned to fall back", () => {
    it("shows fallback-to-all selected and keeps it on an unrelated edit", async () => {
      renderDrawer({ routingMode: "FALLBACK_ALL", routingPolicyId: null });

      await waitFor(() => {
        expect(
          screen.getByTestId("vk-routing-fallback-all").querySelector("input[type=radio]"),
        ).toBeChecked();
      });

      await save();
      expect(lastUpdateInput().routingMode).toBe("FALLBACK_ALL");
      expect(lastUpdateInput().routingPolicyId).toBeNull();
    });
  });

  describe("when the key explicitly does not fall back", () => {
    it("shows no-fallback selected and keeps it", async () => {
      renderDrawer({ routingMode: "NONE", routingPolicyId: null });

      await waitFor(() => {
        expect(
          screen.getByTestId("vk-routing-none").querySelector("input[type=radio]"),
        ).toBeChecked();
      });

      await save();
      expect(lastUpdateInput().routingMode).toBe("NONE");
    });
  });

  describe("when the key carries a budget", () => {
    it("prefills the field and the period, and states the UTC reset regardless of any stored timezone", async () => {
      // The row carries a timezone (settable over the API), but resets
      // are computed in UTC only, so the annotation must not promise it.
      applicableBudgetsData.rows = [ownBudgetRow()];
      renderDrawer();

      await waitFor(() => {
        expect(screen.getByTestId("vk-budget-limit")).toHaveValue("5");
      });
      expect(screen.getByTestId("vk-budget-window")).toHaveValue("DAY");
      expect(screen.getByTestId("vk-budget-annotation").textContent).toBe(
        "Max $5/day, resets 00:00 UTC",
      );
    });

    it("does not list the key's own budget under already-applies", async () => {
      applicableBudgetsData.rows = [
        ownBudgetRow(),
        ownBudgetRow({
          id: "budget-org",
          scopeType: "ORGANIZATION",
          scopeId: ORG_ID,
          scopeLabel: "ACME",
          window: "MONTH",
          limitUsd: "1000",
          timezone: null,
          managedByVirtualKeyId: null,
        }),
      ];
      renderDrawer();

      const list = await screen.findByTestId("vk-applicable-budgets");
      expect(list.textContent).toContain("ACME");
      expect(list.textContent).not.toContain("legacy-key budget");
    });

    /** @scenario Removing a key's budget from the drawer archives it */
    it("clearing the field saves null, the archive-my-budget signal", async () => {
      applicableBudgetsData.rows = [ownBudgetRow()];
      renderDrawer();

      await waitFor(() => {
        expect(screen.getByTestId("vk-budget-limit")).toHaveValue("5");
      });
      await userEvent.clear(screen.getByTestId("vk-budget-limit"));
      expect(screen.getByTestId("vk-budget-annotation").textContent).toContain(
        "No max spending for this key",
      );

      await save();
      expect(lastUpdateInput().budget).toBeNull();
    });
  });

  describe("when the key never had a budget and the field stays empty", () => {
    it("leaves the budget out of the update entirely", async () => {
      renderDrawer();

      await save();
      expect(lastUpdateInput().budget).toBeUndefined();
    });
  });

  describe("when the key has an explicit provider allowlist", () => {
    it("shows exactly those providers checked and persists an edit to them", async () => {
      renderDrawer({
        config: { providersAllowed: ["mp-openai"], modelsAllowed: null },
      });

      await waitFor(() => {
        expect(
          screen.getByTestId("vk-providers-all").querySelector("input[type=checkbox]"),
        ).not.toBeChecked();
      });
      expect(
        screen.getByTestId("vk-provider-mp-openai").querySelector("input[type=checkbox]"),
      ).toBeChecked();
      expect(
        screen.getByTestId("vk-provider-mp-anthropic").querySelector("input[type=checkbox]"),
      ).not.toBeChecked();

      await userEvent.click(screen.getByTestId("vk-provider-mp-anthropic"));
      await save();
      expect(
        [...lastUpdateInput().config.providersAllowed].toSorted((a, b) =>
          a < b ? -1 : Number(a > b),
        ),
      ).toEqual(["mp-anthropic", "mp-openai"]);
    });
  });

  describe("when the key carries cache, rate limit and session settings", () => {
    it("prefills each field from the stored config", async () => {
      renderDrawer({
        config: {
          cache: { mode: "force", ttlS: 600 },
          rateLimits: { rpm: 120, tpm: null, rpd: 5000 },
          realtime: { maxOpenSessions: 3 },
        },
      });

      await waitFor(() => expect(screen.getByDisplayValue("600")).toBeInTheDocument());
      expect(screen.getByDisplayValue("120")).toBeInTheDocument();
      expect(screen.getByDisplayValue("5000")).toBeInTheDocument();
      expect(screen.getByDisplayValue("3")).toBeInTheDocument();
    });
  });

  describe("when the wire left the key's config out", () => {
    it("seeds the defaults instead of failing", async () => {
      renderDrawer({ config: undefined });

      await waitFor(() => expect(screen.getByDisplayValue("legacy-key")).toBeInTheDocument());
      expect(screen.getByDisplayValue("3600")).toBeInTheDocument();
    });
  });

  describe("when the key's config is empty", () => {
    it("prefills the cache default and leaves the limits unlimited", async () => {
      renderDrawer({ config: {} });

      await waitFor(() => expect(screen.getByDisplayValue("3600")).toBeInTheDocument());
      expect(
        screen
          .getAllByPlaceholderText("unlimited")
          .map((input) => input.getAttribute("value") ?? ""),
      ).toEqual(["", "", ""]);
    });
  });

  describe("when the key allows every provider", () => {
    it("keeps persisting the absence of a list on unrelated edits", async () => {
      renderDrawer({ config: {} });

      await waitFor(() =>
        expect(
          screen.getByTestId("vk-providers-all").querySelector("input[type=checkbox]"),
        ).toBeChecked(),
      );
      await save();
      expect(lastUpdateInput().config.providersAllowed).toBeNull();
    });
  });

  describe("when an admin edits a key with LangWatch models off", () => {
    /** @scenario "The virtual key drawer switches LangWatch models on" */
    it("shows the LangWatch models checkbox off, and saves it on once ticked", async () => {
      renderDrawer({ config: {}, traceProjectId: PROJECT_ID });
      const box = () =>
        screen.getByTestId("vk-langwatch-models").querySelector("input[type=checkbox]");

      await waitFor(() => expect(box()).not.toBeChecked());
      await userEvent.click(screen.getByText("Let this key call LangWatch models"));
      await waitFor(() => expect(box()).toBeChecked());
      await save();

      expect(lastUpdateInput().config.langwatchModels).toBe(true);
    });
  });

  describe("when the key already has LangWatch models on", () => {
    it("keeps them on through an unrelated edit", async () => {
      renderDrawer({ config: { langwatchModels: true } });

      await waitFor(() =>
        expect(
          screen.getByTestId("vk-langwatch-models").querySelector("input[type=checkbox]"),
        ).toBeChecked(),
      );
      await save();
      expect(lastUpdateInput().config.langwatchModels).toBe(true);
    });
  });

  describe("when the organisation has no LangWatch models release", () => {
    /** @scenario "The drawer offers LangWatch models only where the organisation has them" */
    it("shows no LangWatch models checkbox", async () => {
      renderDrawer({ config: {} }, { release_langwatch_models_api: false });

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save changes" })).toBeVisible(),
      );
      expect(screen.queryByTestId("vk-langwatch-models")).toBeNull();
    });
  });

  describe("when the key's traces land in a project the viewer can open", () => {
    it("offers the trace destination's traces next to where they land", async () => {
      renderDrawer({ traceProjectId: PROJECT_ID, traceProjectArchived: false });

      const href = await waitFor(() =>
        screen.getByTestId("vk-view-traces").closest("a")?.getAttribute("href"),
      );
      expect(href?.startsWith("/web-app/traces#all-traces?")).toBe(true);
      expect(href).toContain(encodeURIComponent(`"${VK_ID}"`));
    });
  });

  describe("when the project the key traces into was deleted", () => {
    it("keeps the Deleted badge and offers no way to open its traces", async () => {
      renderDrawer({ traceProjectId: PROJECT_ID, traceProjectArchived: true });

      await waitFor(() => expect(screen.getByTestId("vk-trace-destination-deleted")).toBeTruthy());
      expect(screen.queryByTestId("vk-view-traces")).toBeNull();
    });
  });

  describe("when the key carries an expiration date", () => {
    /** @scenario "The edit drawer round-trips the stored date" */
    it("shows the stored day and sends no date back untouched", async () => {
      renderDrawer({ expiresAt: "2030-08-20T09:15:00.000Z" });

      await waitFor(() =>
        expect((screen.getByTestId("vk-expiration-preset") as HTMLSelectElement).value).toBe(
          "custom",
        ),
      );
      expect((screen.getByTestId("vk-expiration-date") as HTMLInputElement).value).toBe(
        "2030-08-20",
      );

      await save();
      // Untouched means untouched: the field is left out, so the stored
      // instant stays exactly where it is. Re-resolving the day would
      // push the key's last minutes to the end of that day instead.
      expect("expiresAt" in lastUpdateInput()).toBe(false);
    });

    /** @scenario "An expired key can still be edited so the date can be extended" */
    it("leaves a passed date out, so an unrelated edit to an expired key saves", async () => {
      renderDrawer({ expiresAt: "2020-01-01T00:00:00.000Z" });

      const nameInput = await waitFor(() => screen.getByDisplayValue("legacy-key"));
      await userEvent.clear(nameInput);
      await userEvent.type(nameInput, "renamed-key");

      await save();
      // A resent past date fails the server's future-date check, which
      // would make renaming an expired key impossible.
      expect("expiresAt" in lastUpdateInput()).toBe(false);
      expect(lastUpdateInput().name).toBe("renamed-key");
    });

    it("clears the date when the choice moves back to Never", async () => {
      renderDrawer({ expiresAt: "2030-08-20T09:15:00.000Z" });

      await waitFor(() => expect(screen.getByTestId("vk-expiration-preset")).toBeTruthy());
      await userEvent.selectOptions(screen.getByTestId("vk-expiration-preset"), "");
      await save();
      expect(lastUpdateInput().expiresAt).toBeNull();
    });

    it("moves the date when a new day is typed", async () => {
      renderDrawer({ expiresAt: "2030-08-20T09:15:00.000Z" });

      const dateInput = await waitFor(() => screen.getByTestId("vk-expiration-date"));
      await userEvent.clear(dateInput);
      await userEvent.type(dateInput, "2030-09-01");
      await save();
      expect((lastUpdateInput().expiresAt as Instant).toString({ fractionalSecondDigits: 3 })).toBe(
        "2030-09-01T23:59:59.999Z",
      );
    });
  });

  describe("when the key never expires", () => {
    it("reads back as Never and keeps sending no date", async () => {
      renderDrawer({ expiresAt: null });

      await waitFor(() =>
        expect((screen.getByTestId("vk-expiration-preset") as HTMLSelectElement).value).toBe(""),
      );
      await save();
      expect("expiresAt" in lastUpdateInput()).toBe(false);
    });
  });
});
