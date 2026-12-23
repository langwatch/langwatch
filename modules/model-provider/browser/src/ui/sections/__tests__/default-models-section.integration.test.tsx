/**
 * @vitest-environment jsdom
 * "+ Add config" and Edit are asserted as the host being asked for the drawer, not as `openDrawer`
 * calls, since `defaultModelOverride` is still `platform/app`'s and this screen only addresses it.
 * Spec: specs/model-providers/role-based-default-models.feature
 */

import {
  UiHostServicesContextProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { DefaultModelsSection } from "../default-models-section.tsx";
import "@testing-library/jest-dom/vitest";

const mockInstantEvalAccess = vi.fn();
const mockGetDefaultModels = vi.fn();
const mockInvalidate = vi.fn();
const mockDelete = vi.fn();

// The section asks the judge preview flag; off unless a case turns it on.
const flagsOn = new Set<string>();
let flagsLoading = false;
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (flag: { name: string }) => ({
    enabled: !flagsLoading && flagsOn.has(flag.name),
    isLoading: flagsLoading,
  }),
}));
const JUDGE_PREVIEW_FLAG = "release_langwatch_judge_preview";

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
  customModels,
  host = new FakeModelProviderHost(),
  noProvidersConfigured = false,
  enabledProviderKeys = null,
  isSaaS = false,
  hierarchy = HIERARCHY,
}: {
  isSaaS?: boolean;
  hierarchy?: ComponentProps<typeof DefaultModelsSection>["hierarchy"];
  enabledProviderKeys?: Set<string> | null;
  displayNames?: Record<string, string>;
  customModels?: ComponentProps<typeof DefaultModelsSection>["customModels"];
  host?: FakeModelProviderHost;
  noProvidersConfigured?: boolean;
} = {}) {
  const base = createUiHostServicesFromHost({
    route: () => ({ params: {}, query: {} }),
    navigate: () => void 0,
  });
  const services: UiHostServices = {
    ...base,
    deployment: {
      isDevelopment: false,
      isSaaS,
      appBaseUrl: "",
      hasNlpService: true,
      hasLangevals: true,
      hasEmailProvider: false,
      hasCloudOps: false,
    },
  };
  return renderWithModelProviderHost(
    <UiHostServicesContextProvider value={services}>
      <DefaultModelsSection
        filter={{ kind: "all" }}
        enabledProviderKeys={enabledProviderKeys}
        noProvidersConfigured={noProvidersConfigured}
        hierarchy={hierarchy}
        displayNames={displayNames}
        {...(customModels ? { customModels } : {})}
      />
    </UiHostServicesContextProvider>,
    host,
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
    flagsOn.clear();
    flagsLoading = false;
  });
  afterEach(() => cleanup());

  describe("given a project with no model provider and no default model rule", () => {
    const EMPTY_PAYLOAD = { ...FAKE_PAYLOAD, configs: [] };

    /** @scenario A project with no model provider still sees Default models where LangWatch Instant (preview) is offered */
    it("shows the table where LangWatch Instant (preview) is offered", () => {
      mockGetDefaultModels.mockReturnValue({ data: EMPTY_PAYLOAD, isLoading: false });
      renderSection({ noProvidersConfigured: true });

      expect(screen.getByTestId("default-models-section")).not.toHaveStyle({ display: "none" });
    });

    /** @scenario A project with no model provider does not see the empty Default models table flash while the offer loads */
    it("keeps the empty table hidden while the access answer is still loading", () => {
      mockGetDefaultModels.mockReturnValue({ data: EMPTY_PAYLOAD, isLoading: false });
      mockInstantEvalAccess.mockReturnValue({ data: undefined, isLoading: true });
      renderSection({ noProvidersConfigured: true });

      expect(screen.getByTestId("default-models-section")).toHaveStyle({ display: "none" });
    });

    /** @scenario A project with no model provider still sees Default models where LangWatch Instant (preview) is offered */
    it("keeps the empty table hidden where it is not offered", () => {
      mockGetDefaultModels.mockReturnValue({ data: EMPTY_PAYLOAD, isLoading: false });
      mockInstantEvalAccess.mockReturnValue({
        data: { hostedReleased: false, offer: "contact_us" },
        isLoading: false,
      });
      renderSection({ noProvidersConfigured: true });

      expect(screen.getByTestId("default-models-section")).toHaveStyle({ display: "none" });
    });
  });

  describe("given a project with no model provider offered only LangWatch Judge (preview)", () => {
    /** @scenario A project with no model provider still sees Default models where only LangWatch Judge (preview) is offered */
    it("shows the table where the judge preview flag is on and Instant is not offered", () => {
      mockGetDefaultModels.mockReturnValue({
        data: { ...FAKE_PAYLOAD, configs: [] },
        isLoading: false,
      });
      mockInstantEvalAccess.mockReturnValue({
        data: { hostedReleased: false, offer: "contact_us" },
        isLoading: false,
      });
      flagsOn.add(JUDGE_PREVIEW_FLAG);
      renderSection({ noProvidersConfigured: true, isSaaS: true });

      expect(screen.getByTestId("default-models-section")).not.toHaveStyle({ display: "none" });
    });
  });

  describe("given a saved LangWatch Judge (preview) row", () => {
    const JUDGE_ROW = {
      data: {
        ...FAKE_PAYLOAD,
        configs: [
          {
            ...FAKE_PAYLOAD.configs[0]!,
            config: { DEFAULT: "openai/gpt-5.5", JUDGE: "langwatch/judge-preview" },
          },
        ],
      },
      isLoading: false,
    };
    const judgeCell = () => screen.getByTestId("config-row-cfg_acme_org-cell-judge");

    /** @scenario A saved LangWatch Judge (preview) is not marked Update needed in the Default models table */
    it("shows no Update needed badge where it is offered, though no provider is named langwatch", () => {
      mockGetDefaultModels.mockReturnValue(JUDGE_ROW);
      flagsOn.add(JUDGE_PREVIEW_FLAG);
      renderSection({ enabledProviderKeys: new Set(["openai"]), isSaaS: true });

      expect(judgeCell()).toHaveTextContent("LangWatch Judge (preview)");
      expect(judgeCell()).not.toHaveTextContent("Update needed");
    });

    /** @scenario A saved LangWatch Judge (preview) shows no badge while its flag is still loading */
    it("shows no badge until the judge preview flag has answered", () => {
      mockGetDefaultModels.mockReturnValue(JUDGE_ROW);
      flagsLoading = true;
      renderSection({ enabledProviderKeys: new Set(["openai"]), isSaaS: true });

      expect(judgeCell()).not.toHaveTextContent("Update needed");
    });

    /** @scenario A saved LangWatch Instant (preview) is marked Update needed where Instant is not offered */
    it("marks a saved LangWatch Instant (preview) only where Instant is not offered", () => {
      const instantRow = {
        data: {
          ...FAKE_PAYLOAD,
          configs: [
            {
              ...FAKE_PAYLOAD.configs[0]!,
              config: { DEFAULT: "langwatch/instant-preview" },
            },
          ],
        },
        isLoading: false,
      };
      const defaultCell = () => screen.getByTestId("config-row-cfg_acme_org-cell-default");
      mockGetDefaultModels.mockReturnValue(instantRow);
      renderSection({ enabledProviderKeys: new Set(["openai"]) });
      expect(defaultCell()).not.toHaveTextContent("Update needed");
      cleanup();

      mockInstantEvalAccess.mockReturnValue({
        data: { hostedReleased: false, offer: "contact_us" },
        isLoading: false,
      });
      renderSection({ enabledProviderKeys: new Set(["openai"]) });
      expect(defaultCell()).toHaveTextContent("Update needed");
    });

    /** @scenario A saved LangWatch Judge (preview) is marked Update needed where its runs are refused */
    it("keeps the badge where the judge preview flag is off", () => {
      mockGetDefaultModels.mockReturnValue(JUDGE_ROW);
      renderSection({ enabledProviderKeys: new Set(["openai"]), isSaaS: true });

      expect(judgeCell()).toHaveTextContent("Update needed");
    });

    /** @scenario A saved LangWatch Judge (preview) is marked Update needed where its runs are refused */
    it("keeps the badge on a self-hosted install, whatever the flag", () => {
      mockGetDefaultModels.mockReturnValue(JUDGE_ROW);
      flagsOn.add(JUDGE_PREVIEW_FLAG);
      renderSection({ enabledProviderKeys: new Set(["openai"]), isSaaS: false });

      expect(judgeCell()).toHaveTextContent("Update needed");
    });

    it("still marks a model of a provider that is not enabled", () => {
      renderSection({ enabledProviderKeys: new Set(["anthropic"]) });

      expect(screen.getByTestId("config-row-cfg_acme_org-cell-default")).toHaveTextContent(
        "Update needed",
      );
    });
  });

  describe("given the organisation graph has not loaded", () => {
    /** @scenario The Default models section renders before the organisation graph has loaded */
    it("renders the table rather than throwing", () => {
      renderSection({ hierarchy: { organization: null, teams: [], projects: [] } });

      expect(screen.getByTestId("config-row-cfg_acme_org")).toBeInTheDocument();
    });
  });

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

  describe("given a default on a model its provider shut down", () => {
    const RETIRED_ROW = {
      ...CUSTOM_MODEL_CONFIG_ROW,
      id: "cfg_retired",
      config: { DEFAULT: "openai/gpt-5" },
    };
    const chip = () => screen.getByTestId("config-row-cfg_retired-cell-default");

    beforeEach(() => {
      mockGetDefaultModels.mockReturnValue({
        data: { ...FAKE_PAYLOAD, configs: [RETIRED_ROW] },
        isLoading: false,
      });
    });

    /** @scenario A default model that was shut down is marked in the Default models table */
    it("marks it as no longer offered", () => {
      renderSection();
      expect(chip()).toHaveTextContent("gpt-5Model no longer offered");
    });

    /** @scenario A default model that was shut down is marked in the Default models table */
    it("leaves one an admin added as a custom model unmarked", () => {
      renderSection({
        customModels: [
          { model: "openai/gpt-5", scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }] },
        ],
      });
      expect(chip()).not.toHaveTextContent("Model no longer offered");
    });

    /** @scenario Another project's custom model does not unmark a default that was shut down */
    it("keeps the mark when only one project added it as a custom model", () => {
      const scopes = [{ type: "ORGANIZATION", id: "org-1", name: "Acme" }];
      mockGetDefaultModels.mockReturnValue({
        data: { ...FAKE_PAYLOAD, configs: [{ ...RETIRED_ROW, scopes }] },
        isLoading: false,
      });
      renderSection({
        customModels: [
          { model: "openai/gpt-5", scopes: [{ scopeType: "PROJECT", scopeId: "proj-1" }] },
        ],
      });
      expect(chip()).toHaveTextContent("Model no longer offered");
    });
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

      /** @scenario "Without LangWatch Instant (preview), the Instant Evals column reads Not set" */
      it("reads Not set where nothing is set, never LangWatch Instant (preview)", () => {
        renderSection();

        const cell = screen.getByTestId("config-row-cfg_acme_org-cell-instant_evals");
        expect(cell.textContent).toBe("Not set");
      });

      /** @scenario "Without LangWatch Instant (preview), the Instant Evals column reads Not set" */
      it("reads Not set where the row pins LangWatch Instant (preview)", () => {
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
          "Not set",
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
