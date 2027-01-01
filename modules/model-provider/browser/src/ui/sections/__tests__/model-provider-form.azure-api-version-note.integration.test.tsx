/**
 * @vitest-environment jsdom
 * Pins the drawer's note on where each Azure api-version is sent.
 * Covers @integration scenarios from specs/ai-gateway/azure-api-version-override.feature.
 */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  const modelProvider = {
    isManagedProvider: query({ managed: false }),
    listAllForOrganizationForFrontend: query([]),
    listAllForProjectForFrontend: query([]),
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

import { MODEL_PROVIDER_FIELD_METADATA } from "../../../model/model-provider-field-metadata.ts";
import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { EditModelProviderForm } from "../model-provider-form.tsx";

const directNote = MODEL_PROVIDER_FIELD_METADATA.azure?.AZURE_OPENAI_API_VERSION?.description;
const gatewayNote = MODEL_PROVIDER_FIELD_METADATA.azure?.AZURE_API_GATEWAY_VERSION?.description;

function renderForm(providerKey: string) {
  return renderWithModelProviderHost(
    <EditModelProviderForm projectId="proj-1" organizationId="org-1" providerKey={providerKey} />,
    new FakeModelProviderHost({ grants: new Set() }),
  );
}

describe("Feature: the Azure drawer says where the api-version is used", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe("given the Azure provider with an endpoint", () => {
    describe("when the drawer is opened", () => {
      /** @scenario "The Azure provider drawer says where the api-version is used" */
      it("explains which endpoints the api-version is sent to", async () => {
        renderForm("azure");

        expect(directNote).toBeTruthy();
        expect(directNote).toMatch(/gateway, a proxy or a full deployment address/i);
        expect(directNote).toMatch(/plain Azure OpenAI resource/i);
        expect(directNote).not.toMatch(/bifrost|aigateway/i);
        expect(await screen.findByText(directNote!)).toBeTruthy();
      });
    });
  });

  describe("given the Azure provider switched to API Management gateway mode", () => {
    describe("when the drawer is opened", () => {
      /** @scenario "The Azure provider drawer says where the api-version is used" */
      it("explains that the version is sent to the gateway", async () => {
        const user = userEvent.setup();
        renderForm("azure");

        await user.click(await screen.findByText("Use API Gateway"));

        expect(gatewayNote).toBeTruthy();
        expect(gatewayNote).toMatch(/sent with every call/i);
        expect(gatewayNote).not.toMatch(/bifrost|aigateway/i);
        expect(await screen.findByText(gatewayNote!)).toBeTruthy();
      });
    });
  });

  describe("given a non-Azure provider", () => {
    describe("when the drawer is opened", () => {
      /** @scenario "A non-Azure provider drawer shows no api-version note" */
      it("shows no api-version note", async () => {
        renderForm("openai");

        await screen.findByText("OPENAI_API_KEY");
        expect(screen.queryByText(directNote!)).toBeNull();
        expect(screen.queryByText(gatewayNote!)).toBeNull();
      });
    });
  });
});
