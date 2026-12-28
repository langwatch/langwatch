// @vitest-environment jsdom
/**
 * The real host and the stub other insight tests use answer alike for the same flags,
 * permissions and project. A wrong flag key in the real wiring fails here.
 * @see modules/insight/specs/insight-inbox.feature
 */
import {
  UiHostServiceProvider,
  UiHostServicesContextProvider,
  UiSession,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import type { UiSessionSnapshot } from "@langwatch/browser-host/session";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  type InsightHostProject,
  InsightHostProvider,
  useInsightHost,
} from "../../model/insight-host.ts";
import { StubInsightHost } from "../../testing.tsx";
import InsightHostMount from "../insight-host-mount.tsx";

type Case = {
  case: string;
  insights: boolean | undefined;
  actions: boolean | undefined;
  dashboards: boolean | undefined;
  permissions: readonly string[];
  project: InsightHostProject | undefined;
};

const PROJECT = { id: "project-1", slug: "acme" };

class CaseSession extends UiSession {
  constructor(private readonly given: Case) {
    super();
  }

  currentUser() {
    return null;
  }

  hasPermission(permission: string): boolean {
    return this.given.permissions.includes(permission);
  }

  isSettled(): boolean {
    return true;
  }

  override snapshot(): UiSessionSnapshot {
    const { project, permissions } = this.given;
    const team = project && { id: "team-1", isPersonal: project.isPersonal === true };
    return {
      session: { status: "anonymous", user: null },
      scope: { status: "ready", organization: { id: "org-1" }, team, project },
      permissions: {
        status: "ready",
        isLoading: false,
        can: (permission: string) => permissions.includes(permission),
        canInOrganization: () => false,
      },
    } as UiSessionSnapshot;
  }
}

/** Reads the four answers every insight surface gates on. */
function HostReader() {
  const host = useInsightHost();
  const project = host.project();
  return (
    <span data-testid="answers">
      {JSON.stringify({
        enabled: host.isEnabled() ?? "unanswered",
        actions: host.isActionsEnabled() ?? "unanswered",
        dashboards: host.isDashboardsEnabled() ?? "unanswered",
        analyticsView: host.hasPermission("analytics:view"),
        otherPermission: host.hasPermission("project:update"),
        project: project
          ? {
              id: project.id,
              slug: project.slug,
              kind: project.kind,
              personal: project.isPersonal === true,
            }
          : "none",
      })}
    </span>
  );
}

function realAnswers(given: Case): string | null {
  const answers: Record<string, boolean | undefined> = {
    [FrontendFlags.release_insights.name]: given.insights,
    [FrontendFlags.release_insight_actions.name]: given.actions,
    [FrontendFlags.release_dashboards.name]: given.dashboards,
  };
  const flags = { flag: ({ name }: { name: string }) => answers[name] };
  const capabilities: UiHostServices = createUiHostServicesFromHost(
    { route: () => ({ params: {}, query: {} }), navigate: () => void 0 },
    new CaseSession(given),
  );
  render(
    <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
      <UiHostServicesContextProvider value={capabilities}>
        <InsightHostMount>
          <HostReader />
        </InsightHostMount>
      </UiHostServicesContextProvider>
    </UiHostServiceProvider>,
  );
  const text = screen.getByTestId("answers").textContent;
  cleanup();
  return text;
}

function stubAnswers(given: Case): string | null {
  render(
    <InsightHostProvider
      value={
        new StubInsightHost({
          enabled: given.insights,
          actionsEnabled: given.actions,
          dashboardsEnabled: given.dashboards,
          permissions: given.permissions,
          project: given.project,
        })
      }
    >
      <HostReader />
    </InsightHostProvider>,
  );
  const text = screen.getByTestId("answers").textContent;
  cleanup();
  return text;
}

afterEach(cleanup);

const CASES: Case[] = [
  {
    case: "both flags on, a viewer, a project",
    insights: true,
    actions: true,
    dashboards: true,
    permissions: ["analytics:view"],
    project: PROJECT,
  },
  {
    case: "release_insights off",
    insights: false,
    actions: true,
    dashboards: true,
    permissions: ["analytics:view"],
    project: PROJECT,
  },
  {
    case: "release_insight_actions off",
    insights: true,
    actions: false,
    dashboards: true,
    permissions: ["analytics:view"],
    project: PROJECT,
  },
  {
    case: "release_dashboards off",
    insights: true,
    actions: true,
    dashboards: false,
    permissions: ["analytics:view"],
    project: PROJECT,
  },
  {
    case: "both flags still loading",
    insights: undefined,
    actions: undefined,
    dashboards: undefined,
    permissions: ["analytics:view"],
    project: PROJECT,
  },
  {
    case: "no analytics:view",
    insights: true,
    actions: true,
    dashboards: true,
    permissions: [],
    project: PROJECT,
  },
  {
    case: "an aggregate project",
    insights: true,
    actions: true,
    dashboards: true,
    permissions: ["analytics:view"],
    project: { ...PROJECT, kind: "aggregate" },
  },
  {
    case: "a personal project",
    insights: true,
    actions: true,
    dashboards: true,
    permissions: ["analytics:view"],
    project: { ...PROJECT, isPersonal: true },
  },
  {
    case: "no project in scope",
    insights: true,
    actions: true,
    dashboards: true,
    permissions: ["analytics:view"],
    project: undefined,
  },
];

describe("given the real insight host and the stub, fed the same conditions", () => {
  it("the real host reads release_insights, release_insight_actions and release_dashboards by their own keys", () => {
    const answers = JSON.parse(
      realAnswers({
        case: "flags differ",
        insights: true,
        actions: false,
        dashboards: false,
        permissions: ["analytics:view"],
        project: PROJECT,
      }) ?? "{}",
    );
    expect(answers).toMatchObject({ enabled: true, actions: false, dashboards: false });
    const actionsOnly = JSON.parse(
      realAnswers({
        case: "only actions on",
        insights: false,
        actions: true,
        dashboards: false,
        permissions: ["analytics:view"],
        project: PROJECT,
      }) ?? "{}",
    );
    expect(actionsOnly).toMatchObject({ enabled: false, actions: true, dashboards: false });
  });

  it.each(CASES)("both answer alike when $case", (given) => {
    expect(realAnswers(given)).toBe(stubAnswers(given));
  });
});
