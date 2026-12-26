/**
 * @vitest-environment jsdom
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { findRecommendedChatModels } from "@langwatch/model-provider-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const validateApiKey = vi.fn();
const updateProvider = vi.fn();
const assignRole = vi.fn();
const listing = { rows: [] as unknown[] };
const codex = {
  phase: { name: "idle" } as Record<string, unknown>,
  begin: vi.fn(),
  cancel: vi.fn(),
};

vi.mock("../../../behavior/use-codex-device-sign-in.ts", () => ({
  useCodexDeviceSignIn: ({ onConnected }: { onConnected: () => void }) => ({
    phase: codex.phase,
    connected: null,
    storedProviderId: null,
    disconnecting: false,
    begin: () => codex.begin(onConnected),
    cancel: codex.cancel,
    disconnect: vi.fn(),
  }),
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
    providers: {},
    modelMetadata: {},
    isLoading: false,
    refetch: vi.fn(),
    hasEnabledProviders: false,
  }),
}));

vi.mock("../../../behavior/model-provider-api.ts", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({ data, isLoading: false, isSuccess: true, refetch: vi.fn() }),
  });
  const mutation = (mutateAsync: (...args: unknown[]) => unknown) => ({
    useMutation: () => ({ mutateAsync, mutate: vi.fn(), isPending: false }),
  });
  const modelProvider = {
    isManagedProvider: query({ managed: false }),
    listAllForOrganizationForFrontend: {
      useQuery: () => ({ data: listing.rows, isLoading: false, isSuccess: true, refetch: vi.fn() }),
    },
    listAllForProjectForFrontend: {
      useQuery: () => ({ data: listing.rows, isLoading: false, isSuccess: true, refetch: vi.fn() }),
    },
    codexStatus: query(undefined),
    codexSignInStart: mutation(vi.fn()),
    codexSignInPoll: mutation(vi.fn()),
    delete: mutation(vi.fn()),
    update: mutation((...args) => updateProvider(...args)),
    validateApiKey: mutation((...args) => validateApiKey(...args)),
    setRoleAssignmentForScope: mutation((...args) => assignRole(...args)),
  };
  const invalidate = () => Promise.resolve();
  const queries = new Proxy({}, { get: () => ({ invalidate }) });
  const useUtils = () => ({ modelProvider: queries });
  return {
    modelProviderApi: { useUtils, modelProvider },
    api: { useUtils, modelProvider },
  };
});

import { describeRefusal } from "../../../model/connection-verdict-copy.ts";
import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { EditModelProviderForm } from "../model-provider-form.tsx";
import { keyedRow } from "./model-provider-drawer-harness.tsx";

function renderGuided(providerKey: string, onSaved = vi.fn(), onFailed = vi.fn()) {
  renderWithModelProviderHost(
    <EditModelProviderForm
      projectId="proj-1"
      organizationId="org-1"
      modelProviderId="new"
      providerKey={providerKey}
      guided
      onSaved={onSaved}
      onFailed={onFailed}
    />,
    new FakeModelProviderHost({ grants: new Set(["organization:manage"]) }),
  );
  return { onSaved, onFailed };
}

describe("the shared provider form in its guided presentation", () => {
  beforeEach(() => {
    validateApiKey.mockReset().mockResolvedValue({ valid: true });
    updateProvider.mockReset().mockResolvedValue({});
    assignRole.mockReset().mockResolvedValue({});
    codex.phase = { name: "idle" };
    listing.rows = [];
    codex.begin.mockReset();
    codex.cancel.mockReset();
  });

  afterEach(() => cleanup());

  describe("when Codex is the selected provider", () => {
    /** @scenario "Retrying after Codex sign-in completes the connection without another sign-in" */
    it("retries the saved Codex selection without starting sign-in again", async () => {
      const user = userEvent.setup();
      const onSaved = vi
        .fn()
        .mockRejectedValueOnce(new Error("assignment failed"))
        .mockResolvedValueOnce(void 0);
      codex.begin.mockImplementationOnce((onConnected: () => void) => onConnected());
      const { onFailed } = renderGuided("openai_codex", onSaved);

      await user.click(screen.getByRole("button", { name: "Sign in with ChatGPT" }));
      const retry = await screen.findByRole("button", { name: "Connect" });
      expect(onFailed).toHaveBeenCalledWith({ provider: "openai_codex", code: "save_failed" });
      expect(screen.queryByText("Connected")).toBeNull();
      await user.click(retry);

      expect(await screen.findByText("Connected")).toBeVisible();
      expect(onSaved).toHaveBeenCalledTimes(2);
      expect(onSaved.mock.calls[1]?.[0]).toBe(onSaved.mock.calls[0]?.[0]);
      expect(codex.begin).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: "Signed in" })).toBeDisabled();
    });

    /** @scenario "The provider marks are one row with Codex first and preselected" */
    it("names Codex, offers Sign in with ChatGPT and asks no scope", () => {
      renderGuided("openai_codex");

      expect(screen.getByText("Codex", { selector: "p" })).toBeInTheDocument();
      expect(
        screen.getByText("Sign in with your ChatGPT account, no API key needed"),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in with ChatGPT" })).toBeEnabled();
      expect(screen.queryByText(/scope/i)).toBeNull();
    });
  });

  describe("when an API key provider is selected", () => {
    /** @scenario "An API key provider asks for the key and offers the default chat models" */
    it("asks for the key, offers the recommended model first and waits for a key", async () => {
      renderGuided("openai");
      expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
      expect(screen.queryByLabelText(/base url/i)).toBeNull();
      expect(screen.queryByText(/scope/i)).toBeNull();
      const [recommended] = findRecommendedChatModels({ provider: "openai", limit: 4 });

      const pills = within(screen.getByRole("group", { name: "Default chat model" })).getAllByRole(
        "button",
      );
      expect(pills).toHaveLength(4);
      expect(pills[0]).toHaveTextContent(`${recommended}recommended`);
      expect(pills[0]).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();

      await userEvent.setup().type(screen.getByLabelText("API key"), "sk-typed");

      expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
    });
  });

  describe("when a provider without a model list is selected", () => {
    /** @scenario "Bedrock and Custom take credentials and a typed model name" */
    it.each([
      ["bedrock", "Bedrock"],
      ["custom", "Custom"],
    ] as const)("hints %s's model is typed", (key, name) => {
      renderGuided(key);

      expect(
        screen.getByText(
          `Type it exactly as deployed: ${name} has no model list we can read for you.`,
        ),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Chat model")).toBeInTheDocument();
      expect(screen.queryByRole("group", { name: "Default chat model" })).toBeNull();
    });

    /** @scenario "Bedrock and Custom take credentials and a typed model name" */
    it("connects Bedrock with the typed model id as the chat model", async () => {
      const { onSaved } = renderGuided("bedrock");
      const user = userEvent.setup();

      await user.type(screen.getByLabelText("Access key ID"), "AKIA-acme");
      await user.type(screen.getByLabelText("Secret access key"), "secret");
      await user.type(screen.getByLabelText("Region"), "us-east-1");
      expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
      await user.type(screen.getByLabelText("Chat model"), "acme.model-v1");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ chatModel: "acme.model-v1" }));
      expect(updateProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          customModels: [expect.objectContaining({ modelId: "acme.model-v1" })],
        }),
      );
    });
  });

  describe("when Azure is selected", () => {
    const [recommended, other] = findRecommendedChatModels({ provider: "openai", limit: 4 });
    let user: ReturnType<typeof userEvent.setup>;
    let onSaved: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
      ({ onSaved } = renderGuided("azure"));
      user = userEvent.setup();
      await user.type(screen.getByLabelText("Endpoint"), "https://acme.openai.azure.com");
      await user.type(screen.getByLabelText("API key"), "azure-key");
    });

    /** @scenario "Azure offers OpenAI's chat models and an optional deployment name" */
    it("offers OpenAI's chat models with the recommendation picked, and a deployment name", () => {
      const group = screen.getByRole("group", { name: "Default chat model" });
      const pills = within(group).getAllByRole("button");

      expect(pills).toHaveLength(4);
      expect(pills[0]).toHaveTextContent(`${recommended}recommended`);
      expect(pills[0]).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByLabelText("Deployment name")).toHaveValue("");
      expect(
        screen.getByText(
          "Pick the model you deployed. If your deployment has a different name, type it instead.",
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
    });

    /** @scenario "Azure connects with the picked model as the deployment" */
    it("checks and saves the picked model as the deployment and Langy's model", async () => {
      if (!other) throw new Error("OpenAI offers fewer than two chat models");
      await user.click(screen.getByRole("button", { name: other }));
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ chatModel: other }));
      expect(validateApiKey).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "azure", model: other }),
      );
      expect(updateProvider).toHaveBeenCalledWith(
        expect.objectContaining({ customModels: [expect.objectContaining({ modelId: other })] }),
      );
      expect(assignRole).toHaveBeenCalledWith(expect.objectContaining({ model: `azure/${other}` }));
    });

    /** @scenario "A typed Azure deployment name wins over the picked model" */
    it("uses a typed deployment name instead of the pill", async () => {
      await user.type(screen.getByLabelText("Deployment name"), "acme-gpt");

      const group = screen.getByRole("group", { name: "Default chat model" });
      for (const pill of within(group).getAllByRole("button")) {
        expect(pill).toHaveAttribute("aria-pressed", "false");
      }
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ chatModel: "acme-gpt" }));
      expect(validateApiKey).toHaveBeenCalledWith(expect.objectContaining({ model: "acme-gpt" }));
      expect(assignRole).toHaveBeenCalledWith(expect.objectContaining({ model: "azure/acme-gpt" }));
    });
  });

  describe("when an Azure row is already stored with its own models", () => {
    /** @scenario "Connecting a stored Azure row keeps its own models" */
    it("keeps the stored models and adds only the final pick", async () => {
      const [recommended, other] = findRecommendedChatModels({ provider: "openai", limit: 4 });
      if (!recommended || !other) throw new Error("OpenAI offers fewer than two chat models");
      listing.rows = [
        {
          ...keyedRow({
            providerKey: "azure",
            apiKey: "AZURE_OPENAI_API_KEY",
            baseUrl: "AZURE_OPENAI_ENDPOINT",
            storedBaseUrl: "https://acme.openai.azure.com",
          }),
          scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
          customModels: [{ modelId: "acme-older", displayName: "acme-older", mode: "chat" }],
        },
      ];
      renderGuided("azure");
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: other }));
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      const saved = updateProvider.mock.calls.at(-1)?.[0] as {
        customModels: { modelId: string }[];
      };
      expect(saved.customModels.map((entry) => entry.modelId)).toEqual(["acme-older", other]);
    });

    /** @scenario "A stored Azure deployment mapping names the deployment checked" */
    it.each([
      ["bare", (model: string) => model],
      ["provider-prefixed", (model: string) => `azure/${model}`],
    ])("checks the deployment a %s mapping key names", async (_shape, keyFor) => {
      const [recommended] = findRecommendedChatModels({ provider: "openai", limit: 1 });
      if (!recommended) throw new Error("OpenAI offers no chat models");
      listing.rows = [
        {
          ...keyedRow({
            providerKey: "azure",
            apiKey: "AZURE_OPENAI_API_KEY",
            baseUrl: "AZURE_OPENAI_ENDPOINT",
            storedBaseUrl: "https://acme.openai.azure.com",
          }),
          scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
          deploymentMapping: { [keyFor(recommended)]: "acme-prod" },
        },
      ];
      renderGuided("azure");
      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/API key/i), "acme-new-key");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      expect(validateApiKey).toHaveBeenCalledWith(expect.objectContaining({ model: "acme-prod" }));
    });
  });

  describe("when Azure has no deployment by the typed name", () => {
    const refusal = {
      code: "provider_deployment_not_found",
      kind: "provider_deployment_not_found",
      retryable: false,
      meta: { provider: "azure", deployment: "acme-typo" },
      httpStatus: 400,
      fault: "customer" as const,
      reasons: [],
    };

    /** @scenario "A missing Azure deployment is named and checked again once corrected" */
    it("names the deployment, saves nothing, and checks a corrected name again", async () => {
      validateApiKey.mockResolvedValueOnce({ valid: false, domainError: refusal });
      renderGuided("azure");
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Endpoint"), "https://acme.openai.azure.com");
      await user.type(screen.getByLabelText("API key"), "azure-key");
      await user.type(screen.getByLabelText("Deployment name"), "acme-typo");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      expect(await screen.findByText(/no deployment named "acme-typo"/)).toBeInTheDocument();
      // The copy says the endpoint works, so the endpoint must not be the field marked wrong.
      expect(screen.getByLabelText("Deployment name")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText("Endpoint")).not.toHaveAttribute("aria-invalid");
      expect(updateProvider).not.toHaveBeenCalled();

      await user.clear(screen.getByLabelText("Deployment name"));
      await user.type(screen.getByLabelText("Deployment name"), "acme-gpt");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      expect(validateApiKey).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: "acme-gpt" }),
      );
    });
  });

  describe("when the provider saves but assigning Langy's model fails", () => {
    /** @scenario "Retrying a failed model assignment reuses the saved credential" */
    it("retries the handoff without saving the credential twice", async () => {
      const onSaved = vi
        .fn()
        .mockRejectedValueOnce(new Error("assignment failed"))
        .mockResolvedValueOnce(void 0);
      const { onFailed } = renderGuided("anthropic", onSaved);
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("API key"), "test-key");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() =>
        expect(onFailed).toHaveBeenCalledWith({ provider: "anthropic", code: "save_failed" }),
      );
      expect(screen.queryByRole("button", { name: "Connected" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Connect" }));
      expect(await screen.findByRole("button", { name: "Connected" })).toBeDisabled();
      expect(onSaved).toHaveBeenCalledTimes(2);
      expect(onSaved.mock.calls[1]?.[0]).toBe(onSaved.mock.calls[0]?.[0]);
      expect(updateProvider).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a typed key is connected", () => {
    /** @scenario "Connecting with a key checks it and then reports Connected" */
    it("reads Checking the key… while checking, then Connected with the picked model", async () => {
      let settle: (value: { valid: boolean }) => void = () => {};
      validateApiKey.mockReturnValue(new Promise((resolve) => (settle = resolve)));
      const { onSaved } = renderGuided("openai");
      const [recommended] = findRecommendedChatModels({ provider: "openai", limit: 4 });
      const user = userEvent.setup();

      await user.type(screen.getByLabelText("API key"), "sk-typed");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      expect(await screen.findByRole("button", { name: "Checking the key…" })).toBeDisabled();
      settle({ valid: true });

      expect(await screen.findByRole("button", { name: "Connected" })).toBeDisabled();
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ chatModel: recommended }));
    });
  });

  describe("when another chat model pill is picked before connecting", () => {
    /** @scenario "The picked chat model pill is the model the connection uses" */
    it("connects with the picked model and locks the pills once connected", async () => {
      const { onSaved } = renderGuided("openai");
      const [recommended, other] = findRecommendedChatModels({ provider: "openai", limit: 4 });
      if (!recommended || !other) throw new Error("OpenAI offers fewer than two chat models");
      const user = userEvent.setup();
      const group = screen.getByRole("group", { name: "Default chat model" });

      await user.click(within(group).getByRole("button", { name: other }));
      expect(within(group).getByRole("button", { name: other })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(within(group).getByRole("button", { name: recommended })).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      await user.type(screen.getByLabelText("API key"), "sk-typed");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ chatModel: other }));
      expect(assignRole).toHaveBeenCalledWith(
        expect.objectContaining({ model: `openai/${other}` }),
      );
      for (const pill of within(group).getAllByRole("button")) expect(pill).toBeDisabled();
    });
  });

  describe("when the provider refuses the typed key", () => {
    const refusal = {
      code: "provider_key_invalid",
      kind: "provider_key_invalid",
      retryable: false,
      meta: {},
      httpStatus: 401,
      fault: "customer" as const,
      reasons: [],
    };
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      validateApiKey.mockResolvedValue({ valid: false, domainError: refusal });
      renderGuided("openai");
      user = userEvent.setup();

      await user.type(screen.getByLabelText("API key"), "sk-refused");
      await user.click(screen.getByRole("button", { name: "Connect" }));
    });

    /** @scenario "A rejected key shows the named error on the field" */
    it("shows the registry's words for the refusal and saves nothing", async () => {
      expect(await screen.findByText(describeRefusal(refusal))).toBeInTheDocument();
      expect(updateProvider).not.toHaveBeenCalled();
    });

    /** @scenario "A refused key stays in the field for the user to fix" */
    it("keeps the refused key in the field across a refresh", async () => {
      await screen.findByText(describeRefusal(refusal));
      listing.rows = [];
      await user.click(screen.getAllByRole("button", { pressed: false })[0] as HTMLElement);

      expect(screen.getByLabelText("API key")).toHaveValue("sk-refused");
    });
  });

  describe("when a key is connected with the recommended model kept", () => {
    /** @scenario "A connected provider is saved at the organization and becomes Langy's model" */
    it("saves at the organization and makes the pick the Default model", async () => {
      renderGuided("openai");
      const [recommended] = findRecommendedChatModels({ provider: "openai", limit: 4 });
      const user = userEvent.setup();

      await user.type(screen.getByLabelText("API key"), "sk-typed");
      await user.click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      expect(updateProvider).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: "ORGANIZATION" }),
      );
      expect(assignRole).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: "ORGANIZATION", model: `openai/${recommended}` }),
      );
    });
  });

  describe("when the Codex sign-in is waiting for approval", () => {
    /** @scenario "The pending Codex sign-in shows the code with a copy button and a Cancel on the status row" */
    it("shows the code with copy and link on one row, and a status with Cancel", async () => {
      codex.phase = {
        name: "pending",
        userCode: "ABCD-1234",
        verificationUrl: "https://auth.openai.com/codex/device",
      };
      renderGuided("openai_codex");
      const user = userEvent.setup();

      expect(screen.getByTestId("codex-pending")).toBeInTheDocument();
      expect(screen.getByTestId("codex-waiting")).toHaveTextContent("Waiting for ChatGPT…");
      expect(screen.getByText("Waiting for ChatGPT…").closest("button")).toBeNull();
      expect(
        screen.getByText("Enter this code on OpenAI's device page to approve the sign-in:"),
      ).toBeInTheDocument();
      const row = screen.getByLabelText("One-time sign-in code").parentElement
        ?.parentElement as HTMLElement;
      expect(within(row).getByRole("link", { name: /Open openai.com/ })).toBeInTheDocument();

      await user.click(within(row).getByRole("button", { name: "Copy code" }));
      expect(await navigator.clipboard.readText()).toBe("ABCD-1234");
      expect(await within(row).findByRole("button", { name: "Code copied" })).toBeInTheDocument();

      const status = screen.getByTestId("codex-waiting");
      await user.click(within(status).getByRole("button", { name: "Cancel" }));
      expect(codex.cancel).toHaveBeenCalled();
    });
  });

  describe("when the Codex sign-in is not approved in time", () => {
    /** @scenario "A Codex sign-in that times out says so and lets the user try again" */
    it("says it timed out and starts again", async () => {
      codex.phase = {
        name: "error",
        message: "The sign-in timed out before it was approved.",
        timedOut: true,
      };
      const { onFailed } = renderGuided("openai_codex");

      expect(onFailed).toHaveBeenCalledWith({
        provider: "openai_codex",
        code: "codex_sign_in_timed_out",
      });
      expect(screen.getByText("The sign-in timed out before it was approved.")).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole("button", { name: "Sign in with ChatGPT" }));
      expect(codex.begin).toHaveBeenCalled();
    });
  });

  describe("when the server carries a key for the provider in its environment", () => {
    /** @scenario "A key already set on the server is used unless the user pastes their own" */
    it("edits the stored row, says so, and keeps the server's key when none is pasted", async () => {
      listing.rows = [
        {
          ...keyedRow({
            providerKey: "openai",
            apiKey: "OPENAI_API_KEY",
            baseUrl: "OPENAI_BASE_URL",
          }),
          id: "row-openai-environment",
          customKeys: null,
          scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
        },
      ];
      renderGuided("openai");

      expect(screen.getByTestId("environment-key-hint")).toHaveTextContent(
        "This server already has a key for OpenAI. Connect to use it, or paste your own.",
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Connect" }));

      await screen.findByRole("button", { name: "Connected" });
      expect(validateApiKey).not.toHaveBeenCalled();
      expect(updateProvider).toHaveBeenCalledWith(
        expect.objectContaining({ id: "row-openai-environment", customKeys: undefined }),
      );
    });
  });
});
