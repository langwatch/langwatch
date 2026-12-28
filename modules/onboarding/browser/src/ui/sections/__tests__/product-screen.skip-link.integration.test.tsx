/**
 * @vitest-environment jsdom
 * "Continue to LangWatch" and the setup tokens follow the address's project, in the new org.
 * Spec: specs/features/onboarding/intent-fork.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("react-contextual-analytics", () => ({
  AnalyticsBoundary: ({ children }: { children: ReactNode }) => children,
  useAnalytics: () => ({ emit: vi.fn() }),
}));

vi.mock("../../elements/screen-lifecycle.tsx", () => ({
  ScreenLifecycle: () => null,
}));

vi.mock("../../../behavior/use-product-flow.ts", () => ({
  useProductFlow: () => ({
    currentScreenIndex: 0,
    flow: { visibleScreens: [0] },
    navigation: { nextScreen: vi.fn(), prevScreen: vi.fn() },
    canGoBack: false,
    handleSelectProduct: vi.fn(),
  }),
}));

const mintScopes = vi.hoisted(
  () => [] as { organizationId?: string; projectId?: string; name: string }[],
);

vi.mock("@langwatch/api-key-client", () => ({
  PROJECT_READ_PERMISSIONS: [],
  useMintPersonalToken: (scope: { organizationId?: string; projectId?: string; name: string }) => {
    mintScopes.push(scope);
    return {
      token: undefined,
      isMinting: false,
      scopeNote: "",
      mint: vi.fn(),
    };
  },
}));

vi.mock("../create-product-screens.tsx", () => ({
  useCreateProductScreens: () => [
    { id: "manually", heading: "Manual Setup", component: () => null },
  ],
}));

import {
  UiHostServicesContextProvider,
  type UiDeployment,
} from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";

import {
  OnboardingHostApi,
  OnboardingHostProvider,
  type OnboardingFlagReading,
  type OnboardingOrganization,
  type OnboardingScope,
} from "../../../model/onboarding-host.ts";
import { ProductScreen } from "../product-screen.tsx";

const DEPLOYMENT: UiDeployment = {
  isDevelopment: false,
  isSaaS: false,
  hasCloudOps: false,
  appBaseUrl: "http://localhost:5560",
  hasNlpService: true,
  hasLangevals: true,
  hasEmailProvider: true,
};

function organizationOf(name: string, slug: string, createdAt: string): OnboardingOrganization {
  return {
    id: `org_${slug}`,
    name,
    slug,
    primaryIntent: "LLM_OPS",
    teams: [
      {
        id: `team_${slug}`,
        name,
        isPersonal: false,
        projects: [{ id: `proj_${slug}`, name, slug: `${slug}-proj`, createdAt }],
      },
    ],
  };
}

const first = organizationOf("First Org", "first", "2026-09-01T00:00:00Z");
const second = organizationOf("Second Org", "second", "2026-10-01T00:00:00Z");

/** The remembered organization is the first one, as it is until the new one is selected. */
class SecondOrganizationHost extends OnboardingHostApi {
  scope(): OnboardingScope {
    return {
      organization: first,
      organizations: [first, second],
      project: undefined,
      isLoading: false,
    };
  }
  currentUser() {
    return { id: "user_1", email: "r@acme.dev", name: "Test User" };
  }
  sessionStatus() {
    return "authenticated" as const;
  }
  route() {
    return {
      pathname: "/onboarding/product",
      asPath: "/onboarding/product",
      params: {},
      query: {},
    };
  }
  navigate() {}
  replace() {}
  hardRedirect() {}
  setQuery() {}
  featureFlag(): OnboardingFlagReading {
    return { enabled: false, isLoading: false };
  }
  signOut() {}
  succeeded() {}
  failed() {}
  async copyToClipboard() {
    return true;
  }
  prefersReducedMotion() {
    return true;
  }
  langy() {
    return { dock() {}, queueKickoff() {}, onScopeAnnounced: () => () => undefined };
  }
  sidebar() {
    return { expandGroup() {}, collapseGroup() {}, restoreAll() {} };
  }
  governance() {
    return { setSampleChoice() {} };
  }
  joinOffers() {
    return [];
  }
}

function renderProductStep(query: Record<string, string>) {
  return render(
    <DesignSystemProvider forcedTheme="light">
      <UiHostServicesContextProvider
        value={{
          ...createUiHostServicesFromHost({
            route: () => ({ params: {}, query, pathname: "/onboarding/product" }),
            navigate: vi.fn(),
          }),
          deployment: DEPLOYMENT,
        }}
      >
        <OnboardingHostProvider value={new SecondOrganizationHost()}>
          <ProductScreen />
        </OnboardingHostProvider>
      </UiHostServicesContextProvider>
    </DesignSystemProvider>,
  );
}

afterEach(() => {
  cleanup();
  mintScopes.length = 0;
});

function lastMintScopes() {
  const byName = new Map(mintScopes.map((scope) => [scope.name, scope]));
  return [...byName.values()].map(({ organizationId, projectId }) => ({
    organizationId,
    projectId,
  }));
}

describe("ProductScreen way out", () => {
  /** @scenario The product step's way out leads into the organization just created */
  it("opens the project the address names when it belongs to another organization", async () => {
    renderProductStep({ projectSlug: "second-proj", step: "via-platform" });
    const link = await screen.findByRole("link", { name: /Continue to LangWatch/ });
    expect(link).toHaveAttribute("href", "/second-proj");
  });

  /** @scenario The product step's way out leads into the organization just created */
  it("makes the setup tokens for the project the way out opens after an organization switch", async () => {
    renderProductStep({ projectSlug: "second-proj", step: "via-platform" });
    await screen.findByRole("link", { name: /Continue to LangWatch/ });
    expect(lastMintScopes()).toEqual([
      { organizationId: "org_second", projectId: "proj_second" },
      { organizationId: "org_second", projectId: "proj_second" },
    ]);
  });

  it("opens the organization's latest project when the address names none", async () => {
    renderProductStep({});
    const link = await screen.findByRole("link", { name: /Continue to LangWatch/ });
    expect(link).toHaveAttribute("href", "/first-proj");
    expect(lastMintScopes()).toEqual([
      { organizationId: "org_first", projectId: "proj_first" },
      { organizationId: "org_first", projectId: "proj_first" },
    ]);
  });
});
