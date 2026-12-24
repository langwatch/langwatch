/**
 * @vitest-environment jsdom
 * The API keys page snippets name the deployment's address, not the cloud one.
 * Spec: specs/features/onboarding/setup-snippet-endpoint.feature,
 * specs/analytics/posthog-campaign-conversion.feature (the CLI lead source)
 */
import type { FirstTouchAttribution } from "@langwatch/onboarding-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const { deployment, lentRef } = vi.hoisted(() => ({
  deployment: { appBaseUrl: "https://langwatch.acme.example", isSaaS: false },
  lentRef: { current: undefined as unknown },
}));

vi.mock("@langwatch/browser-host/lent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLentHooks: () => lentRef.current,
}));

vi.mock("@langwatch/browser-host/capabilities", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const session = {
    currentUser: () => ({ id: "user_1" }),
    hasPermission: () => true,
    isSettled: () => true,
  };
  const capabilities = {
    session,
    navigation: { navigate: vi.fn(), replace: vi.fn() },
    route: { reading: () => ({ params: {}, query: {} }), setQuery: vi.fn() },
    feedback: { succeeded: vi.fn(), warned: vi.fn(), informed: vi.fn(), failed: vi.fn() },
  };
  const scope = { activeScope: () => ({ organizationId: "org_1", projectId: "proj_1" }) };
  return {
    ...original,
    useUiHostServices: () => capabilities,
    useUiScope: () => scope,
    useUiDeployment: () => deployment,
  };
});

vi.mock("@langwatch/browser-host/address", () => ({ useUiAddress: () => "/settings/api-keys" }));
const drawer = { openDrawer: vi.fn() };
vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => drawer,
}));
const graph = { organization: void 0, activeProject: void 0 };
vi.mock("../api-key-organization-graph.ts", () => ({ useApiKeyOrganizationGraph: () => graph }));

import { CLI_LEAD_SOURCE, useApiKeyHost } from "../../model/api-key-host.ts";
import ApiKeyHostMount from "../api-key-host-mount.tsx";

function Endpoint() {
  return <output aria-label="endpoint">{useApiKeyHost().apiEndpoint()}</output>;
}

function StampsCliLeadSource() {
  const host = useApiKeyHost();
  return (
    <button type="button" onClick={() => host.recordLeadSourceIfAbsent(CLI_LEAD_SOURCE)}>
      stamp
    </button>
  );
}

afterEach(() => {
  lentRef.current = undefined;
  cleanup();
});

describe("ApiKeyHostMount", () => {
  describe("when the installation is reached on its own address", () => {
    /** @scenario "The API keys page snippets use the deployment's address" */
    it("hands the snippets that address", () => {
      render(
        <ApiKeyHostMount>
          <Endpoint />
        </ApiKeyHostMount>,
      );

      expect(screen.getByLabelText("endpoint")).toHaveTextContent("https://langwatch.acme.example");
    });
  });
});

describe("given onboarding lends the held first touch", () => {
  describe("when the CLI sign-in screen stamps its lead source", () => {
    /** @scenario "The CLI sign-in stamps its lead source on the held first touch" */
    it("hands the source to onboarding's held first touch", () => {
      const remembered: string[] = [];
      lentRef.current = createApiFixture<FirstTouchAttribution>(
        { rememberLeadSource: ({ source }) => void remembered.push(source) },
        "FirstTouchAttribution",
      );
      render(
        <ApiKeyHostMount>
          <StampsCliLeadSource />
        </ApiKeyHostMount>,
      );

      screen.getByRole("button", { name: "stamp" }).click();

      expect(remembered).toEqual(["cli"]);
    });
  });
});
