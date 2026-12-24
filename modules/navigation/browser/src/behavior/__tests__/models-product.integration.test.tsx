/**
 * @vitest-environment jsdom
 * Spec: modules/navigation/specs/models-product.feature
 */

import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { productPageCommands } from "../../features/command-bar/model/product-commands.ts";
import { NavigationHostProvider } from "../../model/navigation-host.ts";
import { resolveOrgSwitchDestination } from "../../model/resolve-org-switch-destination.ts";
import { isSwitchedOffProductAt } from "../../model/resolve-shell-route.ts";
import { modelsNavItems } from "../../model/section-nav-items.ts";
import { StubNavigationHost } from "../../testing.tsx";
import { useReachableProducts } from "../use-reachable-products.ts";
import { useVisibleSectionNavItems } from "../use-visible-section-nav-items.ts";

const ORGANIZATION = { id: "org_1", name: "Acme", teams: [] };
const ON = { enabled: true, isLoading: false };
const OFF = { enabled: false, isLoading: false };

function reachableWith({
  modelsFlag,
  permissions,
}: {
  modelsFlag: typeof ON;
  permissions: readonly string[];
}) {
  const host = StubNavigationHost.create({
    organization: ORGANIZATION,
    organizations: [ORGANIZATION],
    permissions,
    flags: {
      release_ui_ai_gateway_menu_enabled: ON,
      release_ui_ai_governance_enabled: ON,
      release_ui_models_enabled: modelsFlag,
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NavigationHostProvider value={host}>{children}</NavigationHostProvider>
  );
  return renderHook(() => useReachableProducts(), { wrapper }).result.current.reachableProducts;
}

const PERMISSIONS = ["virtualKeys:view", "governance:view", "gatewayUsage:view"];

function pageCommandsFor(
  reachableProducts: Parameters<typeof productPageCommands>[0]["reachableProducts"],
) {
  return productPageCommands({
    reachableProducts,
    personalProjectSlug: null,
    personalFeatures: undefined,
    codingAgentLinks: { shouldShowSessions: false, shouldShowPullRequests: false },
    gatewayItems: [],
    modelsItems: modelsNavItems,
    governanceItems: [],
  });
}

describe("the Models product", () => {
  describe("when its flag is on and gateway usage may be viewed", () => {
    /** @scenario Models is listed right after Gateway when it is on */
    it("is reachable, right after Gateway", () => {
      const reachable = reachableWith({ modelsFlag: ON, permissions: PERMISSIONS });

      expect(reachable).toEqual(["me", "llm-ops", "gateway", "models", "governance"]);
    });
  });

  describe("when its flag is off", () => {
    /** @scenario Models is absent from the switcher, sidebar and command bar when it is off */
    it("is not reachable, so it has no switcher entry and no Quick Search page", () => {
      const reachable = reachableWith({ modelsFlag: OFF, permissions: PERMISSIONS });

      expect(reachable).not.toContain("models");
      expect(pageCommandsFor(reachable).filter((c) => c.id.startsWith("product-models"))).toEqual(
        [],
      );
    });

    /** @scenario The Models pages answer 404 when the flag is off */
    it("closes its pages and no other gateway page", () => {
      const isFlagOff = (flag: string) => flag === "release_ui_models_enabled";

      expect(isSwitchedOffProductAt({ pathname: "/gateway/models", isFlagOff })).toBe(true);
      expect(isSwitchedOffProductAt({ pathname: "/gateway/models/usage", isFlagOff })).toBe(true);
      expect(isSwitchedOffProductAt({ pathname: "/gateway/usage", isFlagOff })).toBe(false);
    });
  });

  describe("when gateway usage may not be viewed", () => {
    /** @scenario Models is hidden without the gateway usage permission */
    it("is not reachable", () => {
      const reachable = reachableWith({
        modelsFlag: ON,
        permissions: ["virtualKeys:view", "governance:view"],
      });

      expect(reachable).not.toContain("models");
    });
  });

  describe("when it is reachable", () => {
    /** @scenario Quick Search finds the Models pages but not its outside link */
    it("offers its in-app pages to Quick Search and leaves out Docs", () => {
      const labels = pageCommandsFor(["models"]).map((command) => command.label);

      expect(labels).toEqual(["Overview", "Playground", "Usage", "API keys"]);
    });
  });

  describe("when the organization switched to does not have Models", () => {
    /** @scenario Switching to an organization without the flag does not land on Models */
    it("does not land on Models", () => {
      const destination = resolveOrgSwitchDestination({
        currentProduct: "models",
        reachableProducts: ["llm-ops", "gateway"],
        projectSlug: "beta-app",
      });

      expect(destination).toBe("/beta-app");
    });
  });
});

describe("given the Models sidebar entries", () => {
  function visibleLabels({ isSaaS }: { isSaaS: boolean }) {
    const host = StubNavigationHost.create({
      organization: ORGANIZATION,
      organizations: [ORGANIZATION],
      deployment: { isSaaS },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationHostProvider value={host}>{children}</NavigationHostProvider>
    );
    return renderHook(() => useVisibleSectionNavItems(modelsNavItems), {
      wrapper,
    }).result.current.map((item) => item.label);
  }

  /** @scenario Playground, Usage and API keys are left out where the models API cannot be called */
  it("lists Playground, Usage and API keys on LangWatch cloud and leaves them out on a self-hosted install", () => {
    expect(visibleLabels({ isSaaS: true })).toEqual([
      "Overview",
      "Playground",
      "Usage",
      "API keys",
      "Docs",
    ]);
    expect(visibleLabels({ isSaaS: false })).toEqual(["Overview", "Docs"]);
  });
});
