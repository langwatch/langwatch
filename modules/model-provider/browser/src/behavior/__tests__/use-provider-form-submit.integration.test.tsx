/**
 * @vitest-environment jsdom
 *
 * Regression tests for #3785: the submit-time guard fires a toast and aborts when
 * useAsDefaultProvider is true but a selected model belongs to a different provider.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { FormSnapshot } from "../use-provider-form-submit.ts";

// ---------------------------------------------------------------------------
// Mocks — vi.hoisted() ensures variables are available when vi.mock factories
// are hoisted to the top of the file by Vitest's transform step.
// ---------------------------------------------------------------------------

const {
  mockUpdateMutateAsync,
  mockUpdateProjectDefaultModelsMutateAsync,
  mockToasterCreate,
  mockInvalidate,
  mockSetRoleAssignmentMutateAsync,
  mockDefaultModelsInvalidate,
  mockListAllForOrgInvalidate,
} = vi.hoisted(() => ({
  mockUpdateMutateAsync: vi.fn().mockResolvedValue({}),
  mockUpdateProjectDefaultModelsMutateAsync: vi.fn().mockResolvedValue({}),
  mockToasterCreate: vi.fn(),
  mockInvalidate: vi.fn(),
  mockSetRoleAssignmentMutateAsync: vi.fn().mockResolvedValue({ ok: true }),
  mockDefaultModelsInvalidate: vi.fn(),
  mockListAllForOrgInvalidate: vi.fn(),
}));

const mockApi = {
  useUtils: () => ({
    organization: {
      getAll: {
        invalidate: mockInvalidate,
      },
    },
    modelProvider: {
      getAllForProject: { invalidate: vi.fn() },
      getAllForProjectForFrontend: { invalidate: vi.fn() },
      listAllForProjectForFrontend: { invalidate: vi.fn() },
      listAllForOrganizationForFrontend: {
        invalidate: mockListAllForOrgInvalidate,
      },
      getResolvedDefault: { invalidate: vi.fn() },
      getDefaultModelsForProject: {
        invalidate: mockDefaultModelsInvalidate,
      },
    },
  }),
  modelProvider: {
    update: {
      useMutation: () => ({
        mutateAsync: mockUpdateMutateAsync,
      }),
    },
    setRoleAssignmentForScope: {
      useMutation: () => ({
        mutateAsync: mockSetRoleAssignmentMutateAsync,
      }),
    },
  },
  project: {
    updateProjectDefaultModels: {
      useMutation: () => ({
        mutateAsync: mockUpdateProjectDefaultModelsMutateAsync,
      }),
    },
  },
};

// Getters, so the factory reads the map after this module has initialised it:
// a hoisted factory that named `mockApi` directly would run before the const.
vi.mock("../model-provider-api.ts", () => ({
  get api() {
    return mockApi;
  },
  get modelProviderApi() {
    return mockApi;
  },
}));

// The toaster reaches the application through the host port; the port's two
// bindings are stood in so the assertions on `toaster.create` travel unchanged.
vi.mock("../model-provider-feedback.ts", () => ({
  useModelProviderToaster: () => ({ create: mockToasterCreate }),
  useShowErrorToast:
    () =>
    ({ fallbackTitle }: { error: unknown; fallbackTitle?: string }) =>
      mockToasterCreate({ title: fallbackTitle ?? "Something went wrong", type: "error" }),
}));

import { MASKED_KEY_PLACEHOLDER, modelProviders } from "@langwatch/model-provider-contract";

// Import after mocks
import { useProviderFormSubmit } from "../use-provider-form-submit.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildAzureProvider() {
  return {
    provider: "azure",
    enabled: true,
    customKeys: { AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER },
    models: ["gpt-5-mini"],
    embeddingsModels: null,
    disabledByDefault: false,
    deploymentMapping: null,
    extraHeaders: [],
  };
}

function buildSnapshot(overrides: Partial<FormSnapshot> = {}): FormSnapshot {
  return {
    provider: buildAzureProvider(),
    name: "Azure OpenAI",
    routingHandle: "",
    projectId: "proj-1",
    organizationId: "org_test",
    isUsingEnvVars: true,
    customKeys: { AZURE_OPENAI_API_KEY: "****" },
    initialKeys: { AZURE_OPENAI_API_KEY: "****" },
    removedSecrets: [],
    displayKeys: {},
    modeSwitched: false,
    providerKeysSchema: null,
    extraHeaders: [],
    customModels: [],
    customEmbeddingsModels: [],
    useAsDefaultProvider: true,
    projectDefaultModel: "azure/gpt-5-mini",
    projectTopicClusteringModel: "azure/gpt-5-mini",
    projectEmbeddingsModel: null,
    ...overrides,
  };
}

function renderSubmitHook({
  snapshot,
  getAdvancedPayload,
}: {
  snapshot: FormSnapshot;
  getAdvancedPayload?: Parameters<typeof useProviderFormSubmit>[0]["getAdvancedPayload"];
}) {
  return renderHook(() =>
    useProviderFormSubmit({
      getFormSnapshot: () => snapshot,
      getAdvancedPayload,
    }),
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("useProviderFormSubmit()", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("given the save is refused because the base URL is not allowed", () => {
    /** @scenario "A save refused for its base URL says why in the form" */
    it("shows why beside the credential fields instead of failing silently", async () => {
      mockUpdateMutateAsync.mockRejectedValueOnce({
        data: {
          error: {
            code: "model_provider_invalid",
            httpStatus: 400,
            meta: { reason: "endpoint_not_allowed" },
          },
        },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({ useAsDefaultProvider: false }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(result.current.errors.customKeysRoot).toContain("outbound policy");
      expect(result.current.errors.customKeysRoot).toContain("nothing was saved");
      expect(result.current.isSaving).toBe(false);
      expect(mockToasterCreate).not.toHaveBeenCalled();

      act(() => result.current.clearErrors());

      expect(result.current.errors.customKeysRoot).toBeUndefined();
    });
  });

  describe("given the save is refused because the provider would be switched on with no key", () => {
    /** @scenario "A save refused for a missing key asks for it in the form" */
    it("asks for the key beside the credential fields instead of in a toast", async () => {
      mockUpdateMutateAsync.mockRejectedValueOnce({
        data: {
          error: {
            code: "model_provider_credentials_required",
            httpStatus: 400,
            meta: { provider: "openai" },
          },
        },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({ useAsDefaultProvider: false }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(result.current.errors.customKeysRoot).toContain("Add the API key");
      expect(result.current.errors.customKeysRoot).toContain("nothing was saved");
      expect(mockToasterCreate).not.toHaveBeenCalled();
    });
  });

  describe("given the save moves the endpoint with the stored key left masked", () => {
    /** @scenario Moving the endpoint keeps no stored secret that was not typed again */
    it("asks for the key again beside the credential fields instead of in a toast", async () => {
      mockUpdateMutateAsync.mockRejectedValueOnce({
        data: {
          error: {
            code: "model_provider_key_required_for_new_endpoint",
            httpStatus: 400,
            meta: { provider: "azure" },
          },
        },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({ useAsDefaultProvider: false }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(result.current.errors.customKeysRoot).toContain("Type them again");
      expect(result.current.errors.customKeysRoot).toContain("Nothing was saved");
      expect(mockToasterCreate).not.toHaveBeenCalled();
    });
  });

  describe("given useAsDefaultProvider is true and provider is azure", () => {
    describe("when projectDefaultModel belongs to a different provider (openai/gpt-5.2)", () => {
      beforeEach(async () => {
        const snapshot = buildSnapshot({
          projectDefaultModel: "openai/gpt-5.2",
          projectTopicClusteringModel: "azure/gpt-5-mini",
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });
      });

      it("does not call updateProjectDefaultModels mutation", () => {
        expect(mockUpdateProjectDefaultModelsMutateAsync).not.toHaveBeenCalled();
      });

      it("creates an error toast", () => {
        expect(mockToasterCreate).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
      });
    });

    describe("when projectTopicClusteringModel belongs to a different provider (openai/gpt-5-mini)", () => {
      beforeEach(async () => {
        const snapshot = buildSnapshot({
          projectDefaultModel: "azure/gpt-5-mini",
          projectTopicClusteringModel: "openai/gpt-5-mini",
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });
      });

      it("does not call updateProjectDefaultModels mutation", () => {
        expect(mockUpdateProjectDefaultModelsMutateAsync).not.toHaveBeenCalled();
      });

      it("creates an error toast", () => {
        expect(mockToasterCreate).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
      });
    });

    describe("when all models start with azure/ (no mismatch)", () => {
      /** @scenario Default models live in a section below the providers list, not in the drawer */
      it("no longer writes project defaults from the provider drawer", async () => {
        // Project default models are now owned by the page-level
        // DefaultModelsSection (see specs/model-providers/
        // hierarchical-default-models.feature). The drawer's submit path
        // must NOT write to project.defaultModel so it can't silently
        // pin an inherited org/team default onto the project.
        const snapshot = buildSnapshot({
          projectDefaultModel: "azure/gpt-5-mini",
          projectTopicClusteringModel: "azure/gpt-5-mini",
          projectEmbeddingsModel: "azure/text-embedding-3-small",
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });

        expect(mockUpdateProjectDefaultModelsMutateAsync).not.toHaveBeenCalled();
      });
    });
  });

  describe("given useAsDefaultProvider is false", () => {
    describe("when projectDefaultModel belongs to a different provider (openai/gpt-5.2)", () => {
      it("does not fire the mismatch guard — submit proceeds without error toast", async () => {
        const snapshot = buildSnapshot({
          useAsDefaultProvider: false,
          projectDefaultModel: "openai/gpt-5.2",
          projectTopicClusteringModel: "openai/gpt-5-mini",
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });

        // Guard only fires when useAsDefaultProvider is true
        const errorToasts = mockToasterCreate.mock.calls.filter(
          (call) => call[0]?.type === "error",
        );
        expect(errorToasts).toHaveLength(0);
      });

      /** @scenario Toggling "Set as default" off does not write any ModelDefault row */
      it("does not call setRoleAssignmentForScope (the seed remains the only writer)", async () => {
        const snapshot = buildSnapshot({
          useAsDefaultProvider: false,
          projectDefaultModel: "azure/gpt-5-mini",
          projectTopicClusteringModel: "azure/gpt-5-mini",
          projectEmbeddingsModel: null,
          scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });

        expect(mockSetRoleAssignmentMutateAsync).not.toHaveBeenCalled();
      });

      it("still invalidates getDefaultModelsForProject so the section refetches the auto-seeded row", async () => {
        // First-provider create runs seedOnboardingDefaultsForProvider
        // server-side regardless of the "use as default" checkbox. The
        // Default Models card binds to getDefaultModelsForProject, so it
        // MUST invalidate even without opting into the user-pick replay.
        const snapshot = buildSnapshot({
          useAsDefaultProvider: false,
          projectDefaultModel: null,
          projectTopicClusteringModel: null,
          projectEmbeddingsModel: null,
          scopes: [{ scopeType: "PROJECT", scopeId: "proj-1" }],
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });

        expect(mockDefaultModelsInvalidate).toHaveBeenCalled();
      });

      it("invalidates the org-wide provider list so the settings table refetches", async () => {
        // #5380 second root cause: after add/save, the settings table
        // reads listAllForOrganizationForFrontend — without this
        // invalidation it keeps a stale list until window-focus refetch,
        // inviting a duplicate re-add of the row just saved.
        const snapshot = buildSnapshot({
          useAsDefaultProvider: false,
          projectDefaultModel: null,
          projectTopicClusteringModel: null,
          projectEmbeddingsModel: null,
          scopes: [{ scopeType: "PROJECT", scopeId: "proj-1" }],
        });
        const { result } = renderSubmitHook({ snapshot });

        await act(async () => {
          await result.current.submit();
        });

        expect(mockListAllForOrgInvalidate).toHaveBeenCalled();
      });
    });
  });

  describe("given useAsDefaultProvider is true and the picks land on same-provider models", () => {
    /** @scenario The user's onboarding pick wins over the additive seed */
    it("upserts a ModelDefault row per role per scope using the user's picks", async () => {
      const snapshot = buildSnapshot({
        useAsDefaultProvider: true,
        // All picks belong to the azure provider being submitted so the
        // mismatch guard accepts the submit.
        projectDefaultModel: "azure/gpt-5-mini",
        projectTopicClusteringModel: "azure/gpt-5-mini",
        projectEmbeddingsModel: "azure/text-embedding-3-small",
        scopes: [
          { scopeType: "ORGANIZATION", scopeId: "org-1" },
          { scopeType: "PROJECT", scopeId: "proj-1" },
        ],
      });
      const { result } = renderSubmitHook({ snapshot });

      await act(async () => {
        await result.current.submit();
      });

      // 2 scopes × 3 roles = 6 upserts. Each carries the user's picked
      // model (not the registry flagship that the additive seed would
      // have written).
      expect(mockSetRoleAssignmentMutateAsync).toHaveBeenCalledTimes(6);
      // Spot-check the per-scope-per-role payloads.
      expect(mockSetRoleAssignmentMutateAsync).toHaveBeenCalledWith({
        scopeType: "ORGANIZATION",
        scopeId: "org-1",
        role: "DEFAULT",
        model: "azure/gpt-5-mini",
      });
      expect(mockSetRoleAssignmentMutateAsync).toHaveBeenCalledWith({
        scopeType: "ORGANIZATION",
        scopeId: "org-1",
        role: "FAST",
        model: "azure/gpt-5-mini",
      });
      expect(mockSetRoleAssignmentMutateAsync).toHaveBeenCalledWith({
        scopeType: "ORGANIZATION",
        scopeId: "org-1",
        role: "EMBEDDINGS",
        model: "azure/text-embedding-3-small",
      });
      expect(mockSetRoleAssignmentMutateAsync).toHaveBeenCalledWith({
        scopeType: "PROJECT",
        scopeId: "proj-1",
        role: "DEFAULT",
        model: "azure/gpt-5-mini",
      });
    });
  });

  // The drawer never sends a stored secret back, masked or not: a secret goes only when typed,
  // a stored one is removed only by name, and a header keeps its value by naming the stored one.
  describe("given an Azure provider with a stored key, endpoint and header", () => {
    const azureSchema = z
      .object({
        AZURE_OPENAI_API_KEY: z.string().nullable().optional(),
        AZURE_OPENAI_ENDPOINT: z.string().nullable().optional(),
        AZURE_API_GATEWAY_BASE_URL: z.string().nullable().optional(),
      })
      .passthrough();
    const ENDPOINT = "https://acme.openai.azure.com";
    const stored = {
      ...buildAzureProvider(),
      customKeys: { AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER, AZURE_OPENAI_ENDPOINT: ENDPOINT },
      extraHeaders: [{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }],
    };
    const opened = (overrides: Partial<FormSnapshot>) =>
      buildSnapshot({
        provider: stored,
        isUsingEnvVars: false,
        useAsDefaultProvider: false,
        providerKeysSchema: azureSchema,
        customKeys: {
          AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER,
          AZURE_OPENAI_ENDPOINT: ENDPOINT,
        },
        initialKeys: {
          AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER,
          AZURE_OPENAI_ENDPOINT: ENDPOINT,
        },
        displayKeys: { AZURE_OPENAI_API_KEY: true, AZURE_OPENAI_ENDPOINT: true },
        extraHeaders: [
          { key: "x-acme", value: MASKED_KEY_PLACEHOLDER, concealed: true, storedKey: "x-acme" },
        ],
        ...overrides,
      });
    const payloadOf = async (snapshot: FormSnapshot) => {
      const { result } = renderSubmitHook({ snapshot });
      await act(async () => {
        await result.current.submit();
      });
      return mockUpdateMutateAsync.mock.calls[0]?.[0] as Record<string, unknown>;
    };

    const shapes: [string, Partial<FormSnapshot>][] = [
      ["reopened and saved with nothing changed", {}],
      [
        "edited with the key field partly backspaced",
        {
          customKeys: {
            AZURE_OPENAI_API_KEY: "HAS_KEY••••••••••",
            AZURE_OPENAI_ENDPOINT: ENDPOINT,
          },
        },
      ],
      [
        "edited with the key field emptied",
        {
          customKeys: { AZURE_OPENAI_API_KEY: "", AZURE_OPENAI_ENDPOINT: ENDPOINT },
        },
      ],
      [
        "moved to a new endpoint",
        {
          customKeys: {
            AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER,
            AZURE_OPENAI_ENDPOINT: "https://acme-b.openai.azure.com",
          },
        },
      ],
      [
        "given a renamed header",
        {
          extraHeaders: [{ key: "x-renamed", value: MASKED_KEY_PLACEHOLDER, storedKey: "x-acme" }],
        },
      ],
      [
        "switched to the API gateway",
        {
          customKeys: { AZURE_API_GATEWAY_BASE_URL: "https://gw.acme.example" },
          displayKeys: { AZURE_API_GATEWAY_BASE_URL: true },
          modeSwitched: true,
        },
      ],
      [
        "given the stored key removed",
        {
          customKeys: { AZURE_OPENAI_API_KEY: "", AZURE_OPENAI_ENDPOINT: ENDPOINT },
          removedSecrets: ["AZURE_OPENAI_API_KEY"],
        },
      ],
    ];

    /** @scenario The drawer never sends a stored secret back */
    it.each(shapes)("puts no stored secret in the request when %s", async (_name, overrides) => {
      const payload = await payloadOf(opened(overrides));

      expect(JSON.stringify(payload)).not.toContain("••••");
    });

    /** @scenario Saving with nothing typed keeps every stored secret */
    it("sends no keys and names the stored header when nothing was typed", async () => {
      const payload = await payloadOf(opened({}));

      expect(payload.customKeys).toBeUndefined();
      expect(payload.clearedSecrets).toBeUndefined();
      expect(payload.extraHeaders).toEqual([{ key: "x-acme" }]);
    });

    /** @scenario An emptied secret field keeps the stored secret */
    it("treats an emptied key field as no change", async () => {
      const payload = await payloadOf(
        opened({ customKeys: { AZURE_OPENAI_API_KEY: "", AZURE_OPENAI_ENDPOINT: ENDPOINT } }),
      );

      expect(payload.customKeys).toBeUndefined();
      expect(payload.clearedSecrets).toBeUndefined();
    });

    /** @scenario A typed secret replaces the stored one */
    it("sends a typed key with the endpoint as shown", async () => {
      const payload = await payloadOf(
        opened({
          customKeys: { AZURE_OPENAI_API_KEY: "sk-typed", AZURE_OPENAI_ENDPOINT: ENDPOINT },
          extraHeaders: [{ key: "x-acme", value: "header-typed", storedKey: "x-acme" }],
        }),
      );

      expect(payload.customKeys).toEqual({
        AZURE_OPENAI_API_KEY: "sk-typed",
        AZURE_OPENAI_ENDPOINT: ENDPOINT,
      });
      expect(payload.extraHeaders).toEqual([{ key: "x-acme", value: "header-typed" }]);
    });

    /** @scenario Removing a stored secret is an explicit action */
    it("names a removed key in clearedSecrets", async () => {
      const payload = await payloadOf(
        opened({
          customKeys: { AZURE_OPENAI_API_KEY: "", AZURE_OPENAI_ENDPOINT: ENDPOINT },
          removedSecrets: ["AZURE_OPENAI_API_KEY"],
        }),
      );

      expect(payload.clearedSecrets).toEqual(["AZURE_OPENAI_API_KEY"]);
      expect(payload.customKeys).toEqual({ AZURE_OPENAI_ENDPOINT: ENDPOINT });
    });

    /** @scenario A renamed header keeps its stored value */
    it("names the stored header a renamed one keeps its value from", async () => {
      const payload = await payloadOf(
        opened({
          extraHeaders: [{ key: "x-renamed", value: MASKED_KEY_PLACEHOLDER, storedKey: "x-acme" }],
        }),
      );

      expect(payload.extraHeaders).toEqual([{ key: "x-renamed", storedKey: "x-acme" }]);
    });

    /** @scenario Switching Azure to its API gateway removes the direct key and endpoint */
    it("removes the direct key when the drawer switches to the API gateway", async () => {
      const payload = await payloadOf(
        opened({
          customKeys: { AZURE_API_GATEWAY_BASE_URL: "https://gw.acme.example" },
          displayKeys: { AZURE_API_GATEWAY_BASE_URL: true },
          modeSwitched: true,
        }),
      );

      expect(payload.clearedSecrets).toEqual(["AZURE_OPENAI_API_KEY"]);
      expect(payload.customKeys).toEqual({ AZURE_API_GATEWAY_BASE_URL: "https://gw.acme.example" });
    });
  });

  describe("given a stored Vertex AI provider", () => {
    const shown = {
      GOOGLE_APPLICATION_CREDENTIALS: MASKED_KEY_PLACEHOLDER,
      VERTEXAI_PROJECT: "acme-ai",
      VERTEXAI_LOCATION: "europe-west4",
    };
    const payloadOf = async (overrides: Partial<FormSnapshot>) => {
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({
          provider: {
            provider: "vertex_ai",
            enabled: true,
            customKeys: shown,
            models: ["gemini-2.5-flash"],
            embeddingsModels: null,
            disabledByDefault: false,
            deploymentMapping: null,
            extraHeaders: [],
          },
          name: "Vertex AI",
          isUsingEnvVars: false,
          useAsDefaultProvider: false,
          providerKeysSchema: modelProviders.vertex_ai.keysSchema,
          customKeys: shown,
          initialKeys: shown,
          ...overrides,
        }),
      });
      await act(async () => {
        await result.current.submit();
      });
      return mockUpdateMutateAsync.mock.calls[0]?.[0] as Record<string, unknown>;
    };

    const unchangedCredentialEdits: [string, Partial<FormSnapshot>][] = [
      ["is renamed", { name: "Vertex EU" }],
      [
        "gets another model",
        {
          customModels: [
            { modelId: "gemini-2.5-flash", displayName: "gemini-2.5-flash", mode: "chat" },
          ],
        },
      ],
      [
        "has its key field emptied",
        { customKeys: { ...shown, GOOGLE_APPLICATION_CREDENTIALS: "" } },
      ],
    ];

    /** @scenario A save that leaves the credential fields as they were keeps the key */
    it.each(unchangedCredentialEdits)("sends no keys when it %s", async (_name, overrides) => {
      const payload = await payloadOf(overrides);

      expect(payload).toMatchObject({ provider: "vertex_ai" });
      expect(payload.customKeys).toBeUndefined();
    });
  });

  describe("given the parent form opts out of the advanced payload (FF off)", () => {
    /** @scenario Advanced (Gateway) is hidden when the AI gateway feature flag is off */
    it("submits without any advanced fields when getAdvancedPayload returns null", async () => {
      const snapshot = buildSnapshot({
        useAsDefaultProvider: false,
        projectDefaultModel: null,
        projectTopicClusteringModel: null,
      });
      const { result } = renderSubmitHook({
        snapshot,
        getAdvancedPayload: () => null,
      });

      await act(async () => {
        await result.current.submit();
      });

      const payload = mockUpdateMutateAsync.mock.calls[0]?.[0];
      expect(payload).toBeDefined();
      expect(payload).not.toHaveProperty("rateLimitRpm");
      expect(payload).not.toHaveProperty("rateLimitTpm");
      expect(payload).not.toHaveProperty("rateLimitRpd");
      expect(payload).not.toHaveProperty("fallbackPriorityGlobal");
      expect(payload).not.toHaveProperty("providerConfig");
    });
  });

  describe("given the parent form provides an advanced payload (FF on)", () => {
    /** @scenario Single Save persists basic credentials and advanced gateway fields together */
    it("spreads the advanced fields into the same update mutation", async () => {
      const snapshot = buildSnapshot({
        useAsDefaultProvider: false,
        projectDefaultModel: null,
        projectTopicClusteringModel: null,
      });
      const { result } = renderSubmitHook({
        snapshot,
        getAdvancedPayload: () => ({
          gateway: {
            rateLimitRpm: 600,
            rateLimitTpm: null,
            rateLimitRpd: null,
            fallbackPriorityGlobal: 1,
            providerConfig: { region: "us-east-1" },
          },
        }),
      });

      await act(async () => {
        await result.current.submit();
      });

      const payload = mockUpdateMutateAsync.mock.calls[0]?.[0];
      expect(payload?.rateLimitRpm).toBe(600);
      expect(payload?.rateLimitTpm).toBeNull();
      expect(payload?.fallbackPriorityGlobal).toBe(1);
      expect(payload?.providerConfig).toEqual({ region: "us-east-1" });
    });
  });

  describe("given the Advanced section carries only the skip-permissions list", () => {
    it("sends the list and leaves every gateway field out of the payload", async () => {
      const snapshot = buildSnapshot({
        useAsDefaultProvider: false,
        projectDefaultModel: null,
        projectTopicClusteringModel: null,
      });
      const { result } = renderSubmitHook({
        snapshot,
        getAdvancedPayload: () => ({
          gateway: null,
          langySkipPermissionsModels: ["^gpt-9$"],
        }),
      });

      await act(async () => {
        await result.current.submit();
      });

      const payload = mockUpdateMutateAsync.mock.calls[0]?.[0];
      expect(payload?.langySkipPermissionsModels).toEqual(["^gpt-9$"]);
      expect(payload).not.toHaveProperty("rateLimitRpm");
      expect(payload).not.toHaveProperty("providerConfig");
    });
  });

  describe("given a save that imported models from the provider listing", () => {
    /** @scenario The drawer tells the user what the save imported */
    it("toasts how many models were imported and from which provider", async () => {
      mockUpdateMutateAsync.mockResolvedValueOnce({
        modelImport: { status: "imported", added: 3, total: 3 },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({
          name: "My Endpoint",
          useAsDefaultProvider: false,
        }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(mockToasterCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Imported 3 models from My Endpoint",
          type: "success",
        }),
      );
    });

    it("shows a warning when the provider could not list its models", async () => {
      mockUpdateMutateAsync.mockResolvedValueOnce({
        modelImport: { status: "failed" },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({ useAsDefaultProvider: false }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(mockToasterCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Could not list models from this provider",
          type: "warning",
        }),
      );
    });

    it("tells the user to save again when the import was skipped", async () => {
      mockUpdateMutateAsync.mockResolvedValueOnce({
        modelImport: { status: "skipped" },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({ useAsDefaultProvider: false }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(mockToasterCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Models were not imported this time",
          type: "info",
        }),
      );
    });

    it("shows no import toast when nothing new was imported", async () => {
      mockUpdateMutateAsync.mockResolvedValueOnce({
        modelImport: { status: "imported", added: 0, total: 3 },
      });
      const { result } = renderSubmitHook({
        snapshot: buildSnapshot({ useAsDefaultProvider: false }),
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(mockToasterCreate).toHaveBeenCalledTimes(1);
      expect(mockToasterCreate).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Model Provider Updated" }),
      );
    });
  });
});
