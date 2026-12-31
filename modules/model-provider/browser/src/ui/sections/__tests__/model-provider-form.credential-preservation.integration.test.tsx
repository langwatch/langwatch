/**
 * @vitest-environment jsdom
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockMutateAsync,
  mockUseModelProvidersSettings,
  mockListAllForOrganizationForFrontendQuery,
  mockListAllForProjectForFrontendQuery,
  mockValidateApiKey,
} = vi.hoisted(() => ({
  mockMutateAsync: vi.fn().mockResolvedValue({}),
  mockUseModelProvidersSettings: vi.fn(),
  mockListAllForOrganizationForFrontendQuery: vi.fn(),
  mockListAllForProjectForFrontendQuery: vi.fn(),
  mockValidateApiKey: vi.fn().mockResolvedValue(true),
}));

vi.mock("@langwatch/model-provider-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useModelProvidersSettings: (...args: unknown[]) => mockUseModelProvidersSettings(...args),
}));

vi.mock("../../../behavior/model-provider-api.ts", () => {
  const modelProvider = {
    listAllForOrganizationForFrontend: { useQuery: mockListAllForOrganizationForFrontendQuery },
    listAllForProjectForFrontend: { useQuery: mockListAllForProjectForFrontendQuery },
    update: { useMutation: () => ({ mutateAsync: mockMutateAsync, isPending: false }) },
    setRoleAssignmentForScope: {
      useMutation: () => ({
        mutateAsync: vi.fn().mockResolvedValue({ ok: true }),
        isPending: false,
      }),
    },
    isManagedProvider: { useQuery: () => ({ data: { managed: false } }) },
    validateApiKey: { useMutation: () => ({ mutateAsync: mockValidateApiKey, isPending: false }) },
  };
  const useUtils = () => ({ modelProvider: { invalidate: vi.fn() } });
  return {
    modelProviderApi: { useUtils, modelProvider },
    api: { useUtils, modelProvider },
  };
});

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: vi.fn(), openDrawer: vi.fn() }),
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("../../../behavior/use-model-provider-api-key-validation.ts", () => ({
  useModelProviderApiKeyValidation: () => ({
    validate: mockValidateApiKey,
    validateWithCustomUrl: vi.fn().mockResolvedValue(true),
    isValidating: false,
    validationError: undefined,
    clearError: vi.fn(),
  }),
}));

import { MASKED_KEY_PLACEHOLDER } from "@langwatch/model-provider-contract";

import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { EditModelProviderForm } from "../model-provider-form.tsx";
import {
  eitherOrProviders,
  inputFor,
  isMarkedRequired,
  keyedRow,
  makePrimeQueries,
  SELF_HOSTED_URL,
  Wrapper,
} from "./model-provider-drawer-harness.tsx";

const primeQueries = makePrimeQueries({
  providersSettingsMock: mockUseModelProvidersSettings,
  organizationListQuery: mockListAllForOrganizationForFrontendQuery,
  projectListQuery: mockListAllForProjectForFrontendQuery,
});

const renderDrawer = (props: { modelProviderId?: string; providerKey?: string } = {}) =>
  renderWithModelProviderHost(
    <Wrapper>
      <EditModelProviderForm
        projectId="proj-1"
        organizationId="org-1"
        providerKey={props.providerKey ?? "openai"}
        modelProviderId={props.modelProviderId}
      />
    </Wrapper>,
    new FakeModelProviderHost(),
  );

const resetMocks = () => {
  vi.clearAllMocks();
  mockMutateAsync.mockResolvedValue({});
  mockValidateApiKey.mockResolvedValue(true);
};

describe("Feature: edits beside a saved credential leave that credential intact", () => {
  beforeEach(resetMocks);

  afterEach(() => {
    cleanup();
  });

  describe.each(eitherOrProviders)(
    "given a saved $providerKey provider that already holds an API key",
    ({ providerKey, apiKey, baseUrl }) => {
      const rowId = `row-${providerKey}`;

      describe("when a base URL is added", () => {
        /** @scenario The API key stops being required once a base URL is entered */
        it("stops marking the API key required once the base URL covers it", async () => {
          primeQueries([keyedRow({ providerKey, apiKey, baseUrl })]);
          renderDrawer({ modelProviderId: rowId, providerKey });
          const user = userEvent.setup();

          await screen.findByText(apiKey);
          expect(isMarkedRequired(apiKey)).toBe(true);
          await user.type(inputFor(baseUrl), SELF_HOSTED_URL);

          await waitFor(() => {
            expect(isMarkedRequired(apiKey)).toBe(false);
          });
        });
      });

      describe("when the saved provider is edited and saved", () => {
        beforeEach(async () => {
          primeQueries([keyedRow({ providerKey, apiKey, baseUrl })]);
          renderDrawer({ modelProviderId: rowId, providerKey });
          const user = userEvent.setup();

          await screen.findByText(apiKey);
          await user.type(inputFor(baseUrl), SELF_HOSTED_URL);
          await user.click(screen.getByRole("button", { name: /^save$/i }));
        });

        it("leaves the provider's scope selection untouched", async () => {
          await waitFor(() => {
            expect(mockMutateAsync).toHaveBeenCalledTimes(1);
          });
          expect(mockMutateAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              id: rowId,
              scopes: [{ scopeType: "PROJECT", scopeId: "proj-1" }],
            }),
          );
        });

        /**
         * The key the customer never retyped has to go back exactly as it
         * came: the masked placeholder is what tells the server to keep the
         * credential on file. Send the field stripped instead and the save
         * reads as "this provider has no key", which is how a base-URL edit
         * came to delete it.
         */
        /** @scenario Saving with nothing typed keeps every stored secret */
        it("leaves the untouched key out of the save, so the stored one stays", async () => {
          await waitFor(() => {
            expect(mockMutateAsync).toHaveBeenCalledTimes(1);
          });
          expect(mockMutateAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              customKeys: { [baseUrl]: SELF_HOSTED_URL },
            }),
          );
        });
      });

      describe("when the base URL it already had is removed", () => {
        const renderWithStoredBaseUrl = async () => {
          primeQueries([
            keyedRow({
              providerKey,
              apiKey,
              baseUrl,
              storedBaseUrl: SELF_HOSTED_URL,
            }),
          ]);
          renderDrawer({ modelProviderId: rowId, providerKey });
          await screen.findByText(apiKey);
          return userEvent.setup();
        };

        // Prefill is the scenario's given: the drawer must show the stored
        // value, or an untouched field would read as cleared on save.
        it("shows the stored base URL in the field to begin with", async () => {
          await renderWithStoredBaseUrl();

          await waitFor(() => {
            expect(inputFor(baseUrl).value).toBe(SELF_HOSTED_URL);
          });
        });

        /**
         * Emptying a field is a change like any other. Reading it as
         * "nothing happened" left Save disabled, so a base URL added by
         * mistake could never be taken off again.
         */
        /** @scenario Removing the base URL is a change that can be saved */
        it("lets the customer save the removal, keeping the key on file", async () => {
          const user = await renderWithStoredBaseUrl();

          await user.clear(inputFor(baseUrl));
          const save = screen.getByRole("button", { name: /^save$/i });
          await waitFor(() => expect(save).toBeEnabled());
          await user.click(save);

          await waitFor(() => {
            expect(mockMutateAsync).toHaveBeenCalledTimes(1);
          });
          expect(mockMutateAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              customKeys: { [baseUrl]: "" },
            }),
          );
        });
      });
    },
  );

  describe("given a saved Vertex AI provider", () => {
    const apiKey = "GOOGLE_APPLICATION_CREDENTIALS";
    const place = { VERTEXAI_PROJECT: "acme-ai", VERTEXAI_LOCATION: "europe-west4" };

    beforeEach(async () => {
      const row = keyedRow({ providerKey: "vertex_ai", apiKey, baseUrl: "VERTEXAI_LOCATION" });
      primeQueries([
        {
          ...row,
          customKeys: { [apiKey]: MASKED_KEY_PLACEHOLDER, ...place },
          customModels: [{ modelId: "gemini-acme", displayName: "gemini-acme", mode: "chat" }],
        },
      ]);
      renderDrawer({ modelProviderId: row.id, providerKey: "vertex_ai" });
      await screen.findByText(apiKey);
    });

    const clickSave = () =>
      userEvent.setup().click(screen.getByRole("button", { name: /^save$/i }));
    const enter = async (field: HTMLInputElement, value: string) => {
      const user = userEvent.setup();
      await user.clear(field);
      await user.click(field);
      await user.paste(value);
    };
    const savedInput = async () => {
      await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
      return mockMutateAsync.mock.calls[0]?.[0];
    };

    /** @scenario A save that leaves the credential fields as they were keeps the key */
    it("saves a new name without asking for the key", async () => {
      await enter(screen.getByDisplayValue("vertex_ai"), "Vertex EU");
      await clickSave();

      const saved = await savedInput();
      expect(saved).toMatchObject({ name: "Vertex EU" });
      expect(saved.customKeys).toBeUndefined();
    });

    /** @scenario A save that leaves the credential fields as they were keeps the key */
    it("saves a changed model list without asking for the key", async () => {
      await userEvent.setup().click(screen.getByRole("button", { name: "Delete gemini-acme" }));
      await clickSave();

      const saved = await savedInput();
      expect(saved.customModels).toEqual([]);
      expect(saved.customKeys).toBeUndefined();
    });

    /** @scenario A save that leaves the credential fields as they were keeps the key */
    it("saves with nothing changed without asking for the key", async () => {
      await clickSave();

      expect((await savedInput()).customKeys).toBeUndefined();
    });

    /** @scenario Changing a Vertex AI location or project asks for the key again */
    it("sends a new location together with the key typed again", async () => {
      const typed = JSON.stringify({ type: "service_account", project_id: "acme-ai" });

      await enter(inputFor("VERTEXAI_LOCATION"), "us-central1");
      await enter(inputFor(apiKey), typed);
      await clickSave();

      expect((await savedInput()).customKeys).toEqual({
        [apiKey]: typed,
        VERTEXAI_PROJECT: "acme-ai",
        VERTEXAI_LOCATION: "us-central1",
      });
    });

    /** @scenario A typed Vertex AI key has to be a service account key */
    it("refuses a typed key that is not a service account key", async () => {
      await enter(inputFor(apiKey), JSON.stringify({ installed: { client_id: "x" } }));
      await clickSave();

      expect(await screen.findByText(/Paste the service account key/)).toBeInTheDocument();
      expect(mockMutateAsync).not.toHaveBeenCalled();
    });

    /** @scenario Changing a Vertex AI location or project asks for the key again */
    it.each([
      ["VERTEXAI_LOCATION", "us-central1"],
      ["VERTEXAI_PROJECT", "acme-research"],
    ])("shows that the key is needed again for a new %s", async (field, value) => {
      mockMutateAsync.mockRejectedValueOnce({
        data: {
          error: {
            code: "model_provider_key_required_for_new_endpoint",
            httpStatus: 400,
            meta: { provider: "vertex_ai" },
          },
        },
      });

      await enter(inputFor(field), value);
      await clickSave();

      expect(await screen.findByText(/Type them again/)).toBeInTheDocument();
      expect(mockMutateAsync.mock.calls[0]?.[0].customKeys).toEqual({
        ...place,
        [field]: value,
      });
    });

    /** @scenario A Vertex AI location or project has Google Cloud's format */
    it("shows a wrong location beside its field and sends nothing", async () => {
      await enter(inputFor("VERTEXAI_LOCATION"), "us central1");
      await clickSave();

      expect(await screen.findByText(/Enter a Google Cloud location/)).toBeInTheDocument();
      expect(screen.queryByText(/Paste the service account key/)).not.toBeInTheDocument();
      expect(mockMutateAsync).not.toHaveBeenCalled();
    });
  });
});

/**
 * The Azure drawer through every shape a stored key was once lost on: a stored secret never
 * leaves the browser, masked or not (specs/model-providers/provider-configuration.feature).
 */
describe("Feature: the drawer never sends a stored secret back", () => {
  beforeEach(resetMocks);

  afterEach(() => {
    cleanup();
  });

  const ENDPOINT = "https://acme.openai.azure.com";
  const openStoredAzure = async () => {
    primeQueries([
      {
        ...keyedRow({
          providerKey: "azure",
          apiKey: "AZURE_OPENAI_API_KEY",
          baseUrl: "AZURE_OPENAI_ENDPOINT",
          storedBaseUrl: ENDPOINT,
        }),
        extraHeaders: [{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }],
      },
    ]);
    renderDrawer({ modelProviderId: "row-azure", providerKey: "azure" });
    await screen.findByText("AZURE_OPENAI_API_KEY");
    return userEvent.setup();
  };
  const saveAndReadPayload = async (user: ReturnType<typeof userEvent.setup>) => {
    const save = screen.getByRole("button", { name: /^save$/i });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
    return mockMutateAsync.mock.calls[0]?.[0] as Record<string, unknown>;
  };
  const headerNames = () => screen.getAllByPlaceholderText("Header name") as HTMLInputElement[];
  const headerValues = () => screen.getAllByPlaceholderText("Header value") as HTMLInputElement[];

  const edits: [string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>][] = [
    [
      "a header is added",
      async (user) => {
        await user.click(screen.getByRole("button", { name: /add header/i }));
        await user.type(headerNames()[1]!, "x-added");
        await user.type(headerValues()[1]!, "added-secret");
      },
    ],
    [
      "the stored header is renamed",
      async (user) => {
        await user.clear(headerNames()[0]!);
        await user.type(headerNames()[0]!, "x-renamed");
      },
    ],
    [
      "the endpoint is changed",
      async (user) => {
        await user.clear(inputFor("AZURE_OPENAI_ENDPOINT"));
        await user.type(inputFor("AZURE_OPENAI_ENDPOINT"), "https://acme-b.openai.azure.com");
      },
    ],
    [
      "a new key is typed into the masked field",
      async (user) => {
        await user.type(inputFor("AZURE_OPENAI_API_KEY"), "sk-typed");
      },
    ],
    [
      "the provider is renamed",
      async (user) => {
        const name = screen.getByDisplayValue("azure");
        await user.clear(name);
        await user.type(name, "Azure EU");
      },
    ],
  ];

  /** @scenario The drawer never sends a stored secret back */
  it.each(edits)("puts no stored secret in the save when %s", async (_name, edit) => {
    const user = await openStoredAzure();
    await edit(user);

    const payload = await saveAndReadPayload(user);
    expect(JSON.stringify(payload)).not.toContain("••••");
  });

  /** @scenario A renamed header keeps its stored value */
  it("names the stored header a renamed one keeps its value from", async () => {
    const user = await openStoredAzure();
    await user.clear(headerNames()[0]!);
    await user.type(headerNames()[0]!, "x-renamed");

    const payload = await saveAndReadPayload(user);
    expect(payload.extraHeaders).toEqual([{ key: "x-renamed", storedKey: "x-acme" }]);
  });

  /** @scenario A typed secret replaces the stored one */
  it("sends only what was typed after a masked header value", async () => {
    const user = await openStoredAzure();
    await user.click(headerValues()[0]!);
    await user.keyboard("{End}typed-header");

    const payload = await saveAndReadPayload(user);
    expect(payload.extraHeaders).toEqual([{ key: "x-acme", value: "typed-header" }]);
  });

  /** @scenario Saving with nothing typed keeps every stored secret */
  it("leaves out the api-key row the gateway switch added and nobody filled", async () => {
    primeQueries([
      keyedRow({
        providerKey: "azure",
        apiKey: "AZURE_OPENAI_API_KEY",
        baseUrl: "AZURE_OPENAI_ENDPOINT",
        storedBaseUrl: ENDPOINT,
      }),
    ]);
    renderDrawer({ modelProviderId: "row-azure", providerKey: "azure" });
    await screen.findByText("AZURE_OPENAI_API_KEY");
    const user = userEvent.setup();
    await user.click(screen.getByText("Use API Gateway"));
    await user.click(screen.getByText("Use API Gateway"));
    const name = screen.getByDisplayValue("azure");
    await user.clear(name);
    await user.type(name, "Azure EU");

    const payload = await saveAndReadPayload(user);
    expect(payload.extraHeaders).toEqual([]);
  });

  /** @scenario Removing a stored secret is an explicit action */
  it("removes the stored key only through its Remove action", async () => {
    const user = await openStoredAzure();
    await user.click(screen.getByTestId("model-provider-credential-AZURE_OPENAI_API_KEY-remove"));

    const payload = await saveAndReadPayload(user);
    expect(payload.clearedSecrets).toEqual(["AZURE_OPENAI_API_KEY"]);
    expect(payload.customKeys).not.toHaveProperty("AZURE_OPENAI_API_KEY");
  });
});
