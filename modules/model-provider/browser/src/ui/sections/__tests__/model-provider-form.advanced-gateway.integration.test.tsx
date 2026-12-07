/**
 * @vitest-environment jsdom
 * The "Advanced (Gateway)" accordion on EditModelProviderForm, with one Save for basic and
 * advanced fields.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { EXISTING_PROVIDER } = vi.hoisted(() => ({
  EXISTING_PROVIDER: {
    id: "mp_existing",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    disabledAt: null,
    healthStatus: null,
    customKeys: { OPENAI_API_KEY: "sk-stored" },
    deploymentMapping: null,
    scopes: [],
    models: ["openai/gpt-5-mini"],
    embeddingsModels: ["openai/text-embedding-3-small"],
    customModels: [],
    customEmbeddingsModels: [],
    rateLimitRpm: 600,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: 1,
    providerConfig: { region: "us-east-1" },
  },
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: vi.fn(), openDrawer: vi.fn() }),
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("@langwatch/model-provider-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useModelProvidersSettings: () => ({
    providers: { openai: EXISTING_PROVIDER },
    modelMetadata: {},
    isLoading: false,
    refetch: vi.fn(),
    hasEnabledProviders: true,
  }),
}));

vi.mock("../../../behavior/model-provider-api.ts", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({ data, isLoading: false, isSuccess: true, refetch: vi.fn() }),
  });
  const modelProvider = {
    isManagedProvider: query({ managed: false }),
    listAllForOrganizationForFrontend: query([EXISTING_PROVIDER]),
    listAllForProjectForFrontend: query([EXISTING_PROVIDER]),
    update: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
    validateApiKey: {
      useMutation: () => ({
        mutateAsync: vi.fn().mockResolvedValue({ valid: true }),
        isPending: false,
      }),
    },
    setRoleAssignmentForScope: {
      useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
    },
  };
  const useUtils = () => ({ modelProvider: { invalidate: vi.fn() } });
  return {
    modelProviderApi: { useUtils, modelProvider },
    api: { useUtils, modelProvider },
  };
});

import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { EditModelProviderForm } from "../model-provider-form.tsx";

function renderForm() {
  return renderWithModelProviderHost(
    <EditModelProviderForm
      projectId="proj-1"
      organizationId="org-1"
      modelProviderId="mp_existing"
      providerKey="openai"
    />,
    new FakeModelProviderHost(),
  );
}

describe("Feature: Advanced (Gateway) accordion on ModelProvider drawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe("given an existing openai ModelProvider", () => {
    describe("when the drawer renders for openai", () => {
      beforeEach(() => {
        renderForm();
      });

      /** @scenario Advanced (Gateway) renders as a collapsed accordion */
      it("renders the Advanced accordion trigger", async () => {
        expect(await screen.findByText("Advanced")).toBeTruthy();
      });

      it("keeps the rate-limit inputs hidden until the accordion is expanded", async () => {
        await screen.findByText("Advanced");
        // Collapsed-by-default: the accordion content is in the DOM but
        // hidden from accessibility queries via `hidden` attribute. We
        // assert no rate-limit input is exposed.
        const placeholderMatches = screen.queryAllByPlaceholderText(/no cap/i);
        const visible = placeholderMatches.filter((el) => !el.closest("[hidden]"));
        expect(visible).toHaveLength(0);
      });

      // Render-side surface for the single-Save scenario. Wire-level
      // assertion (the payload actually carries basic + advanced
      // together) lives in use-provider-form-submit.integration.test.tsx
      // and binds the same scenario name.
      /** @scenario Single Save persists basic credentials and advanced gateway fields together */
      it("renders only one Save button (no separate Save Advanced)", async () => {
        await screen.findByText("Advanced");
        expect(screen.queryByText(/save advanced/i)).toBeNull();
        const saveButtons = screen.getAllByRole("button", {
          name: /^save$/i,
        });
        expect(saveButtons).toHaveLength(1);
      });

      /** @scenario "A saved gateway rate limit reopens as saved" */
      it("seeds the expanded fields from the stored row rather than the registry default", async () => {
        fireEvent.click(await screen.findByText("Advanced"));

        expect(await screen.findByDisplayValue("600")).toBeTruthy();
        expect(screen.getByDisplayValue("1")).toBeTruthy();
        expect(screen.getByDisplayValue(/"region": ?"us-east-1"/)).toBeTruthy();
      });
    });
  });
});
