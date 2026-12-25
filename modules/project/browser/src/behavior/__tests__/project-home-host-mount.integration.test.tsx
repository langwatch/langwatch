/**
 * @vitest-environment jsdom
 * The project home hands its onboarding snippets the deployment's address,
 * and gates Langy as main's useShowLangy did (team, grant, settled session).
 * Spec: specs/features/onboarding/setup-snippet-endpoint.feature
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

type Reading = {
  team: { id: string } | undefined;
  settled: boolean;
  granted: boolean;
  flag: boolean | undefined;
};

const reading = vi.hoisted((): Reading => ({
  team: void 0,
  settled: true,
  granted: true,
  flag: false,
}));

vi.mock("@langwatch/browser-host/capabilities", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const session = {
    snapshot: () => ({
      scope: {
        status: "ready",
        organization: { id: "org-1", name: "Acme" },
        team: reading.team,
        project: { id: "project-1", name: "Shop", slug: "shop" },
      },
    }),
    currentUser: () => ({ id: "user-1", name: "Ada" }),
    hasPermission: () => reading.granted,
    isSettled: () => reading.settled,
  };
  const capabilities = {
    session,
    navigation: { navigate: vi.fn() },
    route: { reading: () => ({ params: {}, query: {} }) },
  };
  const deployment = {
    isSaaS: false,
    isDevelopment: false,
    appBaseUrl: "https://langwatch.acme.example",
  };
  return {
    ...original,
    useUiHostServices: () => capabilities,
    useUiDeployment: () => deployment,
  };
});

vi.mock("../home-api.ts", () => ({
  homeApi: { organization: { getAll: { useQuery: () => ({ data: void 0 }) } } },
}));

vi.mock("../../model/langy/langy-demo-project.ts", () => ({ isLangyDemoProject: () => false }));

vi.mock("@langwatch/design-system/use-reduced-motion", () => ({ useReducedMotion: () => false }));

import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import {
  createUiScopeHost,
  UiScopeHostProvider,
} from "@langwatch/browser-host/use-organization-team-project";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { useProjectHomeHost } from "../../model/project-home-host.ts";
import ProjectHomeHostMount from "../project-home-host-mount.tsx";

function BaseHost() {
  return <output aria-label="base host">{useProjectHomeHost().deployment().baseHost}</output>;
}

function DashboardsFlag() {
  const isOn = useProjectHomeHost().isDashboardsEnabled() === true;
  return <output aria-label="dashboards">{isOn ? "on" : "off"}</output>;
}

function LangyGate() {
  const { show, isResolving } = useProjectHomeHost().langyVisibility();
  if (isResolving) return <output aria-label="langy">resolving</output>;
  return <output aria-label="langy">{show ? "langy" : "no langy"}</output>;
}

function renderGate({ organizationRole }: { organizationRole: string }) {
  const scope = createUiScopeHost({
    project: () => void 0,
    organization: () => void 0,
    team: () => reading.team,
    organizationRole: () => organizationRole,
  });
  render(
    <UiHostServiceProvider value={new Map([[UiFlagsService.name, { flag: () => reading.flag }]])}>
      <UiScopeHostProvider value={scope}>
        <ProjectHomeHostMount>
          <LangyGate />
        </ProjectHomeHostMount>
      </UiScopeHostProvider>
    </UiHostServiceProvider>,
  );
  return screen.getByLabelText("langy");
}

afterEach(() => {
  cleanup();
  Object.assign(reading, { team: void 0, settled: true, granted: true, flag: false });
});

describe("ProjectHomeHostMount", () => {
  describe("when the installation is reached on its own address", () => {
    /** @scenario "The project home's setup snippets use the deployment's address" */
    it("hands the onboarding snippets that address", () => {
      render(
        <ProjectHomeHostMount>
          <BaseHost />
        </ProjectHomeHostMount>,
      );

      expect(screen.getByLabelText("base host")).toHaveTextContent(
        "https://langwatch.acme.example",
      );
    });
  });
});

describe("ProjectHomeHostMount Dashboards flag", () => {
  /** @scenario "View dashboards opens Dashboards where the reader has them" */
  it("reads release_dashboards, not another flag", () => {
    const flag = ({ name }: { name: string }) => name === FrontendFlags.release_dashboards.name;
    render(
      <UiHostServiceProvider value={new Map([[UiFlagsService.name, { flag }]])}>
        <ProjectHomeHostMount>
          <DashboardsFlag />
        </ProjectHomeHostMount>
      </UiHostServiceProvider>,
    );

    expect(screen.getByLabelText("dashboards")).toHaveTextContent("on");
  });
});

describe("ProjectHomeHostMount Langy gate", () => {
  describe("when an organization member holding langy:view is not on the project's team", () => {
    it("hides Langy", () => {
      reading.flag = true;

      expect(renderGate({ organizationRole: "MEMBER" })).toHaveTextContent("no langy");
    });
  });

  describe("when the reader is on the team and the rollout reveals Langy", () => {
    it("shows Langy", () => {
      Object.assign(reading, { team: { id: "team-1" }, flag: true });

      expect(renderGate({ organizationRole: "MEMBER" })).toHaveTextContent("langy");
    });
  });

  describe("when an organization admin is not on the team", () => {
    it("shows Langy, as main's admin rule does", () => {
      reading.flag = true;

      expect(renderGate({ organizationRole: "ADMIN" })).toHaveTextContent("langy");
    });
  });

  describe("when permissions are still loading", () => {
    it("reads as resolving rather than no Langy", () => {
      Object.assign(reading, { team: { id: "team-1" }, settled: false, granted: false });

      expect(renderGate({ organizationRole: "MEMBER" })).toHaveTextContent("resolving");
    });
  });

  describe("when the rollout flag is still in flight for a reader it could reveal Langy to", () => {
    it("reads as resolving", () => {
      Object.assign(reading, { team: { id: "team-1" }, flag: void 0 });

      expect(renderGate({ organizationRole: "MEMBER" })).toHaveTextContent("resolving");
    });
  });
});
