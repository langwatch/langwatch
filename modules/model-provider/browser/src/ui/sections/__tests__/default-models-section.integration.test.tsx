/**
 * @vitest-environment jsdom
 * "+ Add config" and Edit are asserted as the host being asked for the drawer, not as `openDrawer`
 * calls, since `defaultModelOverride` is still `platform/app`'s and this screen only addresses it.
 * Spec: specs/model-providers/role-based-default-models.feature
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModelProviderHostProvider } from "../../../model/model-provider-host.ts";
import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { DefaultModelsSection } from "../default-models-section.tsx";
import "@testing-library/jest-dom/vitest";

const mockInstantEvalAccess = vi.fn();
const mockGetDefaultModels = vi.fn();
const mockInvalidate = vi.fn();
const mockDelete = vi.fn();

// The drawer asks the judge router flag; off unless a case turns it on.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  modelProviderApi: {
    instantEval: { access: { useQuery: () => mockInstantEvalAccess() } },
    useUtils: () => ({ modelProvider: { invalidate: mockInvalidate } }),
    modelProvider: {
      getDefaultModelsForProject: { useQuery: () => mockGetDefaultModels() },
      deleteDefaultModelsConfig: {
        useMutation: () => ({ mutateAsync: mockDelete, isPending: false }),
      },
    },
  },
}));

const FAKE_PAYLOAD = {
  projectId: "proj-1",
  teamId: "team-1",
  organizationId: "org-1",
  organizationName: "Acme",
  effective: {
    DEFAULT: { model: "openai/gpt-5.5", source: "role_default", scope: "organization" },
    FAST: { model: "openai/gpt-5.4-mini", source: "role_default", scope: "organization" },
    EMBEDDINGS: {
      model: "openai/text-embedding-3-small",
      source: "role_default",
      scope: "organization",
    },
  },
  configs: [
    {
      id: "cfg_acme_org",
      config: {
        DEFAULT: "openai/gpt-5.5",
        FAST: "openai/gpt-5.4-mini",
        EMBEDDINGS: "openai/text-embedding-3-small",
      },
      createdAt: new Date("2026-05-15T12:00:00Z"),
      updatedAt: new Date("2026-05-15T12:00:00Z"),
      authorId: "user-1",
      scopes: [{ type: "ORGANIZATION", id: "org-1", name: "Acme" }],
    },
    {
      id: "cfg_ai_search_override",
      config: { "traces.ai_search": "anthropic/claude-sonnet-4-6" },
      createdAt: new Date("2026-05-16T08:00:00Z"),
      updatedAt: new Date("2026-05-16T08:00:00Z"),
      authorId: "user-1",
      scopes: [{ type: "PROJECT", id: "proj-1", name: "Acme App" }],
    },
  ],
  available: {
    organization: { id: "org-1", name: "Acme" },
    teams: [{ id: "team-1", name: "Platform" }],
    projects: [{ id: "proj-1", name: "Acme App", teamId: "team-1" }],
  },
  features: [
    {
      key: "prompt.create_default",
      role: "DEFAULT",
      displayName: "New prompt model",
      description: "Model written into a freshly created prompt.",
    },
    {
      key: "traces.ai_search",
      role: "FAST",
      displayName: "AI search",
      description: "Natural-language search over your traces.",
    },
  ],
};

const HIERARCHY = {
  organization: { id: "org-1" },
  teams: [{ id: "team-1" }],
  projects: [{ id: "proj-1", teamId: "team-1" }],
};

// #5759: a custom model's configured Display Name must reach the table chip too,
// not just the drawer's dropdown — this pins the section → ModelChip
// prop-threading hop. Deliberately disjoint from its own raw id (never
// "gpt-5.1-custom") so a dropped `displayNames` is provable by exact string
// identity rather than a substring match the raw id could still slip through.
const CUSTOM_MODEL_ID = "gpt-5.1";
const CUSTOM_DISPLAY_NAME = "Ada Prod Model";
const CUSTOM_FULL_ID = `custom/${CUSTOM_MODEL_ID}`;

const CUSTOM_MODEL_CONFIG_ROW = {
  id: "cfg_custom_display_name",
  config: { DEFAULT: CUSTOM_FULL_ID },
  createdAt: new Date("2026-05-15T12:00:00Z"),
  updatedAt: new Date("2026-05-15T12:00:00Z"),
  authorId: "user-1",
  scopes: [{ type: "PROJECT", id: "proj-1", name: "Acme App" }],
};

function renderSection({
  displayNames = {},
  host = new FakeModelProviderHost(),
}: { displayNames?: Record<string, string>; host?: FakeModelProviderHost } = {}) {
  return renderWithModelProviderHost(
    <DefaultModelsSection
      filter={{ kind: "all" }}
      enabledProviderKeys={null}
      noProvidersConfigured={false}
      hierarchy={HIERARCHY}
      displayNames={displayNames}
    />,
    host,
  );
}

/** The section under another host, for a rerender after the address changed. */
function sectionUnder(host: FakeModelProviderHost) {
  return (
    <ModelProviderHostProvider value={host}>
      <DefaultModelsSection
        filter={{ kind: "all" }}
        enabledProviderKeys={null}
        noProvidersConfigured={false}
        hierarchy={HIERARCHY}
        displayNames={{}}
      />
    </ModelProviderHostProvider>
  );
}

describe("given the Default Models table", () => {
  beforeEach(() => {
    mockGetDefaultModels.mockReturnValue({ data: FAKE_PAYLOAD, isLoading: false });
    mockInstantEvalAccess.mockReturnValue({
      data: { hostedReleased: true, offer: "enable" },
      isLoading: false,
    });
    mockInvalidate.mockReset();
    mockDelete.mockReset();
  });
  afterEach(() => cleanup());

  /** @scenario The Default Models page shows the list of override rules */
  it("renders one row per config in the All-you-can-see view", () => {
    renderSection();
    expect(screen.getByTestId("config-row-cfg_acme_org")).toBeInTheDocument();
    expect(screen.getByTestId("config-row-cfg_ai_search_override")).toBeInTheDocument();
  });

  /** @scenario A freshly onboarded org shows its three seeded org-scope rules */
  it("places role-level models in their matching column", () => {
    renderSection();
    const orgRow = screen.getByTestId("config-row-cfg_acme_org");
    expect(screen.getByTestId("config-row-cfg_acme_org-cell-default").textContent).toMatch(
      /gpt-5\.5/,
    );
    expect(screen.getByTestId("config-row-cfg_acme_org-cell-fast").textContent).toMatch(
      /gpt-5\.4-mini/,
    );
    expect(screen.getByTestId("config-row-cfg_acme_org-cell-embeddings").textContent).toMatch(
      /text-embedding-3-small/,
    );
    // The scope chip carries the organization name, not the bare type.
    expect(orgRow.textContent).toMatch(/Acme/);
  });

  describe("when Edit is picked from a row menu", () => {
    /** @scenario Editing an assignment row opens the drawer pre-filled with that rule */
    it("addresses the override drawer with the row's id", async () => {
      const { host } = renderSection();
      fireEvent.click(screen.getByTestId("config-row-cfg_acme_org-actions"));
      fireEvent.click(await screen.findByTestId("config-row-cfg_acme_org-edit"));

      expect(host.drawerOpens).toEqual([
        { drawer: "defaultModelOverride", params: { editingId: "cfg_acme_org" } },
      ]);
    });
  });

  describe("when Delete is picked from a row menu", () => {
    /** @scenario Deleting a config via the row menu removes the row */
    it("fires the delete mutation for that row", async () => {
      renderSection();
      fireEvent.click(screen.getByTestId("config-row-cfg_acme_org-actions"));
      fireEvent.click(await screen.findByTestId("config-row-cfg_acme_org-delete"));

      expect(mockDelete).toHaveBeenCalledWith({ id: "cfg_acme_org" });
    });

    it("refreshes every default-model cache so unmoved surfaces see the removal", async () => {
      const { host } = renderSection();
      fireEvent.click(screen.getByTestId("config-row-cfg_acme_org-actions"));
      fireEvent.click(await screen.findByTestId("config-row-cfg_acme_org-delete"));

      await vi.waitFor(() => {
        expect(mockInvalidate).toHaveBeenCalled();
        expect(host.successes).toEqual([{ title: "Config deleted" }]);
      });
    });

    it("hands a refusal to the host rather than composing its own sentence", async () => {
      const refusal = { data: { error: { code: "insufficient_permissions" } } };
      mockDelete.mockRejectedValueOnce(refusal);
      const { host } = renderSection();
      fireEvent.click(screen.getByTestId("config-row-cfg_acme_org-actions"));
      fireEvent.click(await screen.findByTestId("config-row-cfg_acme_org-delete"));

      await vi.waitFor(() => {
        expect(host.failures).toEqual([
          { error: refusal, fallbackTitle: "Couldn't remove the default model" },
        ]);
      });
    });
  });

  describe("when + Add config is clicked", () => {
    /** @scenario Adding an override opens a drawer with a scope chip picker and per-role model selectors */
    it("addresses the override drawer with no row, so it opens in create mode", () => {
      const { host } = renderSection();
      fireEvent.click(screen.getByTestId("add-config-button"));

      expect(host.drawerOpens).toEqual([{ drawer: "defaultModelOverride", params: {} }]);
    });
  });

  describe("given the Instant Evals column", () => {
    /** @scenario "The Default models table shows an Instant Evals column defaulting to LangWatch Instant (preview)" */
    it("reads LangWatch Instant (preview) where nothing is set, never Not configured", () => {
      renderSection();

      expect(screen.getByRole("columnheader", { name: "Instant Evals" })).toBeInTheDocument();
      const cell = screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals");
      expect(cell.textContent).toBe("LangWatch Instant (preview)");
      expect(cell.textContent).not.toMatch(/Not configured/);
    });

    /** @scenario "Default models names the written id LangWatch Instant (preview)" */
    it("reads LangWatch Instant (preview) where the row stores the written id", () => {
      mockGetDefaultModels.mockReturnValue({
        data: {
          ...FAKE_PAYLOAD,
          configs: [
            { ...FAKE_PAYLOAD.configs[0]!, config: { INSTANT_EVALS: "langwatch/instant-evals" } },
          ],
        },
        isLoading: false,
      });
      renderSection();

      expect(screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals").textContent).toBe(
        "LangWatch Instant (preview)",
      );
    });

    /** @scenario "Default models names the written id LangWatch Instant (preview)" */
    it("reads LangWatch Instant (preview) on an instant_eval.judge feature chip that stores the written id", () => {
      mockGetDefaultModels.mockReturnValue({
        data: {
          ...FAKE_PAYLOAD,
          configs: [
            {
              ...FAKE_PAYLOAD.configs[0]!,
              config: {
                INSTANT_EVALS: "inception/decisions:mercury-decide",
                "instant_eval.judge": "langwatch/instant-evals",
              },
            },
          ],
          features: [
            ...FAKE_PAYLOAD.features,
            {
              key: "instant_eval.judge",
              role: "INSTANT_EVALS",
              displayName: "Instant Evals",
              description: "The decision model Instant Evals and their judged columns run on.",
            },
          ],
        },
        isLoading: false,
      });
      renderSection();

      const cell = screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals");
      expect(cell.textContent).toContain("LangWatch Instant (preview)");
      expect(cell.textContent).not.toContain("instant-evals");
    });

    describe("when LangWatch Instant (preview) is neither released nor one switch away", () => {
      beforeEach(() => {
        mockInstantEvalAccess.mockReturnValue({
          data: { hostedReleased: false, offer: "contact_us" },
          isLoading: false,
        });
      });

      /** @scenario "Without LangWatch Instant (preview), the Instant Evals column asks for a decision model" */
      it("reads Choose a decision model where nothing is set, never LangWatch Instant (preview)", () => {
        renderSection();

        const cell = screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals");
        expect(cell.textContent).toBe("Choose a decision model");
      });

      /** @scenario "Without LangWatch Instant (preview), the Instant Evals column asks for a decision model" */
      it("reads Choose a decision model where the row pins LangWatch Instant (preview)", () => {
        mockGetDefaultModels.mockReturnValue({
          data: {
            ...FAKE_PAYLOAD,
            configs: [
              {
                ...FAKE_PAYLOAD.configs[0]!,
                config: { INSTANT_EVALS: "langwatch/instant-preview" },
              },
            ],
          },
          isLoading: false,
        });
        renderSection();

        expect(screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals").textContent).toBe(
          "Choose a decision model",
        );
      });

      it("still reads the project's own decision model", () => {
        mockGetDefaultModels.mockReturnValue({
          data: {
            ...FAKE_PAYLOAD,
            configs: [
              {
                ...FAKE_PAYLOAD.configs[0]!,
                config: { INSTANT_EVALS: "inception/decisions:mercury-decide" },
              },
            ],
          },
          isLoading: false,
        });
        renderSection();

        expect(screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals").textContent).toBe(
          "Inception Mercury Decide",
        );
      });
    });

    it("reads the picked decision model's label, not its id", () => {
      mockGetDefaultModels.mockReturnValue({
        data: {
          ...FAKE_PAYLOAD,
          configs: [
            {
              ...FAKE_PAYLOAD.configs[0]!,
              config: { INSTANT_EVALS: "inception/decisions:mercury-decide" },
            },
          ],
        },
        isLoading: false,
      });
      renderSection();

      expect(screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals").textContent).toBe(
        "Inception Mercury Decide",
      );
    });
  });

  describe("given the Judge column", () => {
    /** @scenario "The table shows a Judge column after Instant Evals" */
    it("is the last role column, after Instant Evals", () => {
      renderSection();

      const headers = screen.getAllByRole("columnheader").map((header) => header.textContent);
      expect(headers.indexOf("Judge")).toBe(headers.indexOf("Instant Evals") + 1);
      expect(screen.getByTestId("config-row-cfg_acme_org-cell-judge")).toBeInTheDocument();
    });

    /** @scenario "An unset Judge cell shows the Default model faded" */
    it("shows the Default model, faded as inherited, where Judge is unset", () => {
      renderSection();

      const cell = screen.getByTestId("config-row-cfg_acme_org-cell-judge");
      const chip = cell.querySelector('[data-testid="model-chip-openai/gpt-5.5"]');
      expect(chip).not.toBeNull();
      expect(chip).toHaveAttribute("data-inherited", "true");
    });

    it("shows a Judge pick at full strength", () => {
      mockGetDefaultModels.mockReturnValue({
        data: {
          ...FAKE_PAYLOAD,
          configs: [
            {
              ...FAKE_PAYLOAD.configs[0]!,
              config: { DEFAULT: "openai/gpt-5.5", JUDGE: "anthropic/claude-sonnet-4-6" },
            },
          ],
        },
        isLoading: false,
      });
      renderSection();

      const cell = screen.getByTestId("config-row-cfg_acme_org-cell-judge");
      const chip = cell.querySelector('[data-testid="model-chip-anthropic/claude-sonnet-4-6"]');
      expect(chip).not.toBeNull();
      expect(chip).not.toHaveAttribute("data-inherited");
    });
  });

  describe("given the Langy column", () => {
    /** @scenario "An unset Langy cell shows the Default model faded" */
    it("shows the Default model, faded as inherited, where Langy is unset", () => {
      renderSection();

      const cell = screen.getByTestId("config-row-cfg_acme_org-cell-langy");
      const chip = cell.querySelector('[data-testid="model-chip-openai/gpt-5.5"]');
      expect(chip).not.toBeNull();
      expect(chip).toHaveAttribute("data-inherited", "true");
      expect(cell.textContent).not.toMatch(/Not configured/);
    });

    /** @scenario "A Langy cell with no Langy and no Default model reads Not configured" */
    it("reads Not configured where neither Langy nor Default is set", () => {
      mockGetDefaultModels.mockReturnValue({
        data: {
          ...FAKE_PAYLOAD,
          configs: [{ ...FAKE_PAYLOAD.configs[0]!, config: { FAST: "openai/gpt-5.4-mini" } }],
        },
        isLoading: false,
      });
      renderSection();

      const cell = screen.getByTestId("config-row-cfg_acme_org-cell-langy");
      expect(cell.textContent).toMatch(/Not configured/);
    });
  });

  describe("given a config whose role model is a renamed custom model", () => {
    describe("when the section receives the resolved displayNames map", () => {
      it("renders the table chip with the configured display name, not the raw model id", () => {
        mockGetDefaultModels.mockReturnValue({
          data: { ...FAKE_PAYLOAD, configs: [CUSTOM_MODEL_CONFIG_ROW] },
          isLoading: false,
        });

        renderSection({ displayNames: { [CUSTOM_FULL_ID]: CUSTOM_DISPLAY_NAME } });

        const defaultCell = screen.getByTestId("config-row-cfg_custom_display_name-cell-default");
        expect(within(defaultCell).getByTestId(`model-chip-${CUSTOM_FULL_ID}`).textContent).toBe(
          CUSTOM_DISPLAY_NAME,
        );
      });
    });
  });
});

describe("given the page is opened on the Instant Evals setup address", () => {
  const setupHost = () => new FakeModelProviderHost({ query: { setup: "instant-evals" } });

  beforeEach(() => {
    mockInstantEvalAccess.mockReturnValue({
      data: { hostedReleased: false, offer: "not_in_license" },
      isLoading: false,
    });
  });
  afterEach(() => cleanup());

  describe("when the organization has a config", () => {
    /** @scenario "The Instant Evals setup address opens the decision model picker" */
    it("opens the organization's config once, on the Instant Evals picker", () => {
      mockGetDefaultModels.mockReturnValue({ data: FAKE_PAYLOAD, isLoading: false });
      const host = setupHost();
      renderSection({ host });

      expect(host.drawerOpens).toEqual([
        {
          drawer: "defaultModelOverride",
          params: { editingId: "cfg_acme_org", focusRole: "INSTANT_EVALS" },
          withoutQuery: ["setup"],
        },
      ]);
    });
  });

  describe("when the organization has no config", () => {
    /** @scenario "The Instant Evals setup address opens the decision model picker" */
    it("opens a new config at the organization scope, on the Instant Evals picker", () => {
      mockGetDefaultModels.mockReturnValue({
        data: { ...FAKE_PAYLOAD, configs: [FAKE_PAYLOAD.configs[1]!] },
        isLoading: false,
      });
      const host = setupHost();
      renderSection({ host });

      expect(host.drawerOpens).toEqual([
        {
          drawer: "defaultModelOverride",
          params: { scopeType: "ORGANIZATION", scopeId: "org-1", focusRole: "INSTANT_EVALS" },
          withoutQuery: ["setup"],
        },
      ]);
    });
  });

  describe("when the address already opens a provider form", () => {
    /** @scenario "The Instant Evals setup address never replaces a drawer the address already opens" */
    it("leaves the provider form open and only drops the setup key", () => {
      mockGetDefaultModels.mockReturnValue({ data: FAKE_PAYLOAD, isLoading: false });
      const host = new FakeModelProviderHost({
        query: {
          setup: "instant-evals",
          "drawer.open": "editModelProvider",
          "drawer.provider": "inception",
        },
      });
      renderSection({ host });

      expect(host.drawerOpens).toEqual([]);
      expect(host.queryWrites).toEqual([
        {
          setup: undefined,
          "drawer.open": "editModelProvider",
          "drawer.provider": "inception",
        },
      ]);
    });
  });

  describe("when the address still names an organization to switch to", () => {
    /** @scenario "The Instant Evals setup address waits for the organization it names" */
    it("opens nothing and keeps the setup key until the switch has happened", () => {
      mockGetDefaultModels.mockReturnValue({ data: FAKE_PAYLOAD, isLoading: false });
      const host = new FakeModelProviderHost({
        query: { setup: "instant-evals", org: "acme" },
      });
      renderSection({ host });

      expect(host.drawerOpens).toEqual([]);
      expect(host.queryWrites).toEqual([]);
    });

    /** @scenario "The Instant Evals setup address waits for the organization it names" */
    it("opens the named organization's config once the switch has dropped org", () => {
      mockGetDefaultModels.mockReturnValue({ data: FAKE_PAYLOAD, isLoading: false });
      const before = new FakeModelProviderHost({ query: { setup: "instant-evals", org: "beta" } });
      const { rerender } = renderSection({ host: before });
      const after = new FakeModelProviderHost({
        query: { setup: "instant-evals" },
        scope: {
          organizationId: "org-2",
          teamId: "team-1",
          projectId: "proj-1",
          projectSlug: "web-app",
        },
      });

      rerender(sectionUnder(after));

      expect(before.drawerOpens).toEqual([]);
      expect(after.drawerOpens).toEqual([
        {
          drawer: "defaultModelOverride",
          params: { editingId: "cfg_acme_org", focusRole: "INSTANT_EVALS" },
          withoutQuery: ["setup"],
        },
      ]);
    });
  });

  describe("when the address has no setup query", () => {
    it("opens no drawer", () => {
      mockGetDefaultModels.mockReturnValue({ data: FAKE_PAYLOAD, isLoading: false });
      const host = new FakeModelProviderHost();
      renderSection({ host });

      expect(host.drawerOpens).toEqual([]);
    });
  });
});
