/**
 * @vitest-environment jsdom
 * Regression for a bug where the org-scope drawer offered "Inherit (from project)" — inheritance
 * only flows wide to narrow — saving it as empty config surfaced a raw 500 and stacked rows.
 * Binds specs/model-providers/role-based-default-models.feature.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type * as actualModule from "@langwatch/design-system/scope-chip-picker";
import { featuresByRole } from "@langwatch/model-provider-contract";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModelProviderHostProvider } from "../../../model/model-provider-host.ts";
import { FakeModelProviderHost } from "../../../testing.tsx";
import { DefaultModelOverrideDrawer } from "../default-model-override-drawer.tsx";

const mockCloseDrawer = vi.fn();
const mockGetDefaultModels = vi.fn();
const mockGetInheritedValues = vi.fn();
const mockListAllForProjectForFrontend = vi.fn();
const mockSave = vi.fn();
const mockInvalidate = vi.fn();
const ORG_SCOPE_PICK = [{ scopeType: "ORGANIZATION", scopeId: "org-1" }];
const mockPickedScopes = { current: ORG_SCOPE_PICK };

// The drawer asks the judge router flag; off unless a case turns it on.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    closeDrawer: mockCloseDrawer,
    openDrawer: vi.fn(),
    drawerOpen: () => false,
    canGoBack: false,
    goBack: vi.fn(),
    currentDrawer: undefined,
  }),
  useDrawerParams: () => ({}),
}));

// The picker stub exposes one button that picks the organization scope (or the
// scopes a test sets), so create-mode tests can drive the scope selection
// without the real multi-select dropdown.
vi.mock("@langwatch/design-system/scope-chip-picker", async () => {
  const actual = await vi.importActual<typeof actualModule>(
    "@langwatch/design-system/scope-chip-picker",
  );
  return {
    ...actual,
    ScopeChipPicker: ({
      onChange,
    }: {
      onChange: (next: { scopeType: string; scopeId: string }[]) => void;
    }) => (
      <button
        type="button"
        data-testid="pick-org-scope"
        aria-label="Pick organization scope"
        onClick={() => onChange(mockPickedScopes.current)}
      />
    ),
  };
});

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  modelProviderApi: {
    // Not answered yet: LangWatch Instant (preview) stays offered, as before the read lands.
    instantEval: { access: { useQuery: () => ({ data: undefined, isLoading: true }) } },
    useUtils: () => ({ modelProvider: { invalidate: mockInvalidate } }),
    modelProvider: {
      getDefaultModelsForProject: {
        useQuery: () => mockGetDefaultModels(),
      },
      getInheritedValuesForScopes: {
        useQuery: () => mockGetInheritedValues(),
      },
      listDecisionModelsForScopes: { useQuery: () => ({ data: [], isLoading: false }) },
      listAllForProjectForFrontend: {
        useQuery: () => mockListAllForProjectForFrontend(),
      },
      saveDefaultModelsConfig: {
        useMutation: () => ({ mutateAsync: mockSave, isPending: false }),
      },
    },
  },
}));

// jsdom has no Element.scrollTo, which the select machine calls when an item is picked.
Element.prototype.scrollTo = () => undefined;

const ORG_CONFIG_ROW = {
  id: "cfg_org",
  config: { DEFAULT: "openai/gpt-5.5" },
  createdAt: new Date("2026-05-15T12:00:00Z"),
  updatedAt: new Date("2026-05-15T12:00:00Z"),
  authorId: "user-1",
  scopes: [{ type: "ORGANIZATION" as const, id: "org-1", name: "Acme" }],
};

const PROJECT_CONFIG_ROW = {
  id: "cfg_proj",
  config: {},
  createdAt: new Date("2026-05-16T12:00:00Z"),
  updatedAt: new Date("2026-05-16T12:00:00Z"),
  authorId: "user-1",
  scopes: [{ type: "PROJECT" as const, id: "proj-1", name: "Acme App" }],
};

function payloadWith(configs: unknown[]) {
  return {
    projectId: "proj-1",
    teamId: "team-1",
    organizationId: "org-1",
    organizationName: "Acme",
    effective: {
      DEFAULT: {
        model: "gemini/gemini-2.5-pro",
        source: "role_default",
        scope: "project",
      },
      FAST: null,
      LANGY: null,
      EMBEDDINGS: null,
    },
    configs,
    available: {
      organization: { id: "org-1", name: "Acme" },
      teams: [{ id: "team-1", name: "Platform" }],
      projects: [{ id: "proj-1", name: "Acme App", teamId: "team-1" }],
    },
    features: featuresByRole("DEFAULT"),
  };
}

let host: FakeModelProviderHost;

function drawerTree(editingId?: string) {
  return (
    <DesignSystemProvider forcedTheme="light">
      <ModelProviderHostProvider value={host}>
        <DefaultModelOverrideDrawer editingId={editingId} />
      </ModelProviderHostProvider>
    </DesignSystemProvider>
  );
}

function renderDrawer(editingId?: string) {
  return render(drawerTree(editingId));
}

/** The config payload of the drawer's first save call. */
function savedConfig(): Record<string, string> | undefined {
  return (mockSave.mock.calls[0]?.[0] as { config: Record<string, string> } | undefined)?.config;
}

describe("<DefaultModelOverrideDrawer/> inherit direction and save integrity", () => {
  beforeEach(() => {
    host = new FakeModelProviderHost();
    mockPickedScopes.current = ORG_SCOPE_PICK;
    mockGetDefaultModels.mockReturnValue({
      data: payloadWith([ORG_CONFIG_ROW, PROJECT_CONFIG_ROW]),
      isLoading: false,
    });
    mockGetInheritedValues.mockReturnValue({
      data: { inherited: {}, referenceScope: null },
      isLoading: false,
    });
    mockListAllForProjectForFrontend.mockReturnValue({
      data: [
        {
          provider: "openai",
          enabled: true,
          customModels: [],
          customEmbeddingsModels: [],
        },
      ],
      isLoading: false,
      isError: false,
    });
    mockSave.mockReset();
    mockSave.mockResolvedValue({ id: "cfg_org" });
    mockInvalidate.mockReset();
    mockInvalidate.mockResolvedValue(void 0);
    mockCloseDrawer.mockReset();
  });
  afterEach(() => cleanup());

  describe("when editing a project-scoped config that inherits from the organization", () => {
    /** @scenario The inherit entry names the wider scope the value comes from */
    it("labels the inherit entry with the wider scope, never the project's own view", async () => {
      mockGetInheritedValues.mockReturnValue({
        data: {
          inherited: {
            DEFAULT: {
              model: "openai/gpt-5.5",
              source: "role_default",
              scope: "organization",
            },
          },
          referenceScope: { scopeType: "PROJECT", scopeId: "proj-1" },
        },
        isLoading: false,
      });

      renderDrawer("cfg_proj");

      expect(screen.getAllByText("Inherit (from organization)").length).toBeGreaterThan(0);
      expect(screen.queryByText("Inherit (from project)")).not.toBeInTheDocument();

      // The entry is a label over a value that flows down, not a value
      // of its own: leaving it selected saves the key as absent.
      fireEvent.click(screen.getByTestId("config-save"));
      await vi.waitFor(() => expect(mockSave).toHaveBeenCalled());
      expect(savedConfig()).not.toHaveProperty("DEFAULT");
    });
  });

  describe("when a project-scoped config pins keys the organization also supplies", () => {
    /** @scenario Inherit row is a real, selectable option in the model picker */
    it("lets the user click the inherit row, which drops that key from the saved config", async () => {
      const pinned = {
        ...PROJECT_CONFIG_ROW,
        id: "cfg_pinned",
        config: { DEFAULT: "openai/gpt-5.4", FAST: "openai/gpt-5.4-mini" },
      };
      mockGetDefaultModels.mockReturnValue({ data: payloadWith([pinned]), isLoading: false });
      mockGetInheritedValues.mockReturnValue({
        data: {
          inherited: {
            DEFAULT: { model: "openai/gpt-5.5", source: "role_default", scope: "organization" },
          },
          referenceScope: { scopeType: "PROJECT", scopeId: "proj-1" },
        },
        isLoading: false,
      });
      renderDrawer("cfg_pinned");

      const row = screen.getByTestId("role-row-default");
      await userEvent.setup().click(within(row).getByRole("combobox"));
      const listbox = document.getElementById(
        within(row).getByRole("combobox").getAttribute("aria-controls") ?? "",
      );
      const inheritRow = within(listbox as HTMLElement).getByTestId(
        "provider-model-selector-inherit",
      );
      expect(within(inheritRow).getByText("Inherit (from organization)")).toBeInTheDocument();
      await userEvent.setup().click(inheritRow);
      fireEvent.click(screen.getByTestId("config-save"));

      await vi.waitFor(() => expect(mockSave).toHaveBeenCalled());
      expect(savedConfig()).toEqual({ FAST: "openai/gpt-5.4-mini" });
    });
  });

  describe("when adding a config scoped to the organization", () => {
    /** @scenario At organization scope the inherit entry reads "Not configured" */
    it("offers a plain Not configured entry instead of a reverse-direction inherit", () => {
      // The server walk for a picked organization scope excludes the
      // organization itself and has nothing wider, so every key comes
      // back without a cascade hit.
      mockGetInheritedValues.mockReturnValue({
        data: {
          inherited: { DEFAULT: null },
          referenceScope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
        },
        isLoading: false,
      });

      renderDrawer(undefined);
      fireEvent.click(screen.getByTestId("pick-org-scope"));

      expect(screen.getAllByText("Not configured").length).toBeGreaterThan(0);
      expect(screen.queryByText(/Inherit \(from/)).not.toBeInTheDocument();
    });
  });

  describe("when adding a config with no model picked", () => {
    /** @scenario Save is disabled while a new config carries no model at all */
    it("keeps save clickable, names the missing model and sends nothing", () => {
      renderDrawer(undefined);

      fireEvent.click(screen.getByTestId("pick-org-scope"));
      const save = screen.getByTestId("config-save");
      expect(save).not.toBeDisabled();
      fireEvent.click(save);

      expect(screen.getByTestId("models-error")).toHaveTextContent(
        "Set a model for at least one role.",
      );
      expect(mockSave).not.toHaveBeenCalled();
      expect(within(screen.getByTestId("role-row-default")).getByRole("combobox")).toHaveFocus();
    });
  });

  describe("when adding a config with no scope picked", () => {
    it("names the missing scope and sends nothing", () => {
      renderDrawer(undefined);

      fireEvent.click(screen.getByTestId("config-save"));

      expect(screen.getByTestId("scope-error")).toHaveTextContent("Pick at least one scope.");
      expect(mockSave).not.toHaveBeenCalled();
    });
  });

  describe("when saving an edit", () => {
    /** @scenario Saving an edit targets the config row that was opened */
    it("stays disabled until the target loads, then sends that config's id", async () => {
      mockGetDefaultModels.mockReturnValue({
        data: undefined,
        isLoading: true,
      });
      // One mount throughout, so the unsettled-to-settled transition and
      // the hydration latch it drives are the thing under test. Two
      // separate mounts would each start from a clean latch and prove
      // nothing about either.
      const { rerender } = renderDrawer("cfg_org");
      expect(screen.getByTestId("config-save")).toBeDisabled();

      mockGetDefaultModels.mockReturnValue({
        data: payloadWith([ORG_CONFIG_ROW, PROJECT_CONFIG_ROW]),
        isLoading: false,
      });
      rerender(drawerTree("cfg_org"));

      const save = screen.getByTestId("config-save");
      expect(save).not.toBeDisabled();
      fireEvent.click(save);

      await vi.waitFor(() => {
        expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ id: "cfg_org" }));
      });
      // Hydrated from the settled row, not left empty by the latch.
      expect(savedConfig()).toEqual({ DEFAULT: "openai/gpt-5.5" });
    });

    /** @scenario Retargeting the open drawer to another row saves that row's values */
    it("re-hydrates when the open drawer is pointed at a different row", async () => {
      // The drawer is non-modal and CurrentDrawer renders it without a
      // key, so the pencil behind it swaps `editingId` on the SAME
      // mount. A latch that hydrated only once would keep the first
      // row's values and write them onto the second row.
      const { rerender } = renderDrawer("cfg_org");
      rerender(drawerTree("cfg_proj"));

      fireEvent.click(screen.getByTestId("config-save"));

      await vi.waitFor(() => {
        expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ id: "cfg_proj" }));
      });
      expect(savedConfig()).toEqual({});
    });
  });

  describe("when an edit clears every key back to inherit", () => {
    /** @scenario Editing every key to Inherit tells the user the config was removed */
    it("reports that the config was removed, not updated", async () => {
      renderDrawer("cfg_proj");

      const save = screen.getByTestId("config-save");
      expect(save).not.toBeDisabled();
      fireEvent.click(save);

      await vi.waitFor(() => {
        expect(host.successes).toContainEqual(
          expect.objectContaining({
            title: "Config removed, every value inherits now",
          }),
        );
      });
      expect(mockSave).toHaveBeenCalledWith(
        expect.objectContaining({ id: "cfg_proj", config: {} }),
      );
    });
  });

  describe("when the cache refresh after a saved config fails", () => {
    /** @scenario A cache refresh that fails after the write still reads as saved */
    it("still reports the save as done", async () => {
      mockInvalidate.mockRejectedValue(new Error("cache sync unavailable"));
      renderDrawer("cfg_proj");

      fireEvent.click(screen.getByTestId("config-save"));

      await vi.waitFor(() => {
        expect(host.successes).toContainEqual(
          expect.objectContaining({
            title: "Config removed, every value inherits now",
          }),
        );
      });
      expect(host.failures).toHaveLength(0);
    });
  });

  describe("when adding a config for a scope that already has one", () => {
    /** @scenario Adding a config for a scope that already has one says what it keeps and what it replaces */
    it("shows a note that picked roles replace the config and Inherit keeps its models", () => {
      renderDrawer(undefined);

      expect(screen.queryByTestId("replaced-configs-note")).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("pick-org-scope"));

      const note = screen.getByTestId("replaced-configs-note");
      expect(note).toHaveTextContent("Acme already has default models");
      expect(note).toHaveTextContent(
        "Roles you pick here replace that config's models; roles left on Inherit keep them",
      );
    });

    /** @scenario Adding a config for a scope that already has one says what it keeps and what it replaces */
    it("says nothing is kept when another picked scope has no config", () => {
      mockPickedScopes.current = [...ORG_SCOPE_PICK, { scopeType: "TEAM", scopeId: "team-1" }];
      renderDrawer(undefined);

      fireEvent.click(screen.getByTestId("pick-org-scope"));

      const note = screen.getByTestId("replaced-configs-note");
      expect(note).toHaveTextContent("Saving replaces that config");
      expect(note).toHaveTextContent("roles left on Inherit come from the wider scopes");
    });

    /** @scenario Adding a config for a scope that already has one says what it keeps and what it replaces */
    it("says nothing is kept when an edited config takes another config's scope", () => {
      renderDrawer("cfg_proj");

      fireEvent.click(screen.getByTestId("pick-org-scope"));

      const note = screen.getByTestId("replaced-configs-note");
      expect(note).toHaveTextContent("Acme already has default models");
      expect(note).toHaveTextContent("roles left on Inherit come from the wider scopes");
    });
  });
});
