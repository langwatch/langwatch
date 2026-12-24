/**
 * Automation's answer to the port its screens declare: every method projects
 * a `@langwatch/browser-host` host service. The org/team graph and this
 * application's own address read honestly empty: no capability yet. §10.1.
 */

import { publicAllowsInsecureLocalUrls } from "@langwatch/automation-contract";
import {
  useUiHostServices,
  useUiDeployment,
  useUiScope,
  type UiFeedback,
  type UiNavigation,
  type UiRoute,
  type UiSession,
} from "@langwatch/browser-host/capabilities";
import { useDrawer } from "@langwatch/browser-host/drawer";
import { type UiFlags, useUiFlags } from "@langwatch/browser-host/feature-flag";
import { resolveUiFailureCopy } from "@langwatch/browser-host/feedback";
import type { UiScopeHost } from "@langwatch/browser-host/use-organization-team-project";
import { readPublicAppConfig } from "@langwatch/browser/public-config";
import { AddOrEditDatasetRoutedDrawerToken } from "@langwatch/dataset-client";
import type { DatasetColumns } from "@langwatch/dataset-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import type { SlackConnectionSaved } from "@langwatch/slack-contract";
import { useMemo, type ReactNode } from "react";

import {
  AutomationHost,
  AutomationHostProvider,
  type AutomationDatasetCreation,
  type AutomationDrawer,
  type AutomationFailureNotice,
  type AutomationOrganization,
  type AutomationProject,
  type AutomationRouteReading,
  type AutomationScope,
  type AutomationSuccessNotice,
  type AutomationTeam,
} from "../model/automation-host.ts";
import { automationApi } from "./automation-api.ts";

/** Writes a registered drawer's address, clearing every stale `drawer.*` key. */
function openDrawerAddress({
  drawer,
  params,
  route,
}: {
  drawer: string;
  params?: Readonly<Record<string, string | undefined>>;
  route: UiRoute;
}): void {
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(route.reading().query)) {
    next[key] = key.startsWith("drawer.") ? void 0 : value;
  }
  next["drawer.open"] = drawer;
  for (const [key, value] of Object.entries(params ?? {})) next[`drawer.${key}`] = value;
  route.setQuery(next);
}

/** The graph as the read answers it, richer than the port's own shapes. */
type AutomationOrganizationGraph = {
  id: string;
  name: string;
  slug: string;
  teams: { id: string; name: string; slug: string }[];
};

/** A stable reference, so a query still loading never re-triggers a memo below it. */
const NO_ORGANIZATIONS: readonly AutomationOrganizationGraph[] = [];

class HostServiceAutomationHost extends AutomationHost {
  constructor(
    private readonly members: {
      hostScope: AutomationScope;
      currentProject: AutomationProject | undefined;
      session: UiSession;
      navigation: UiNavigation;
      uiRoute: UiRoute;
      feedback: UiFeedback;
      openRegisteredDrawer: ReturnType<typeof useDrawer>["openDrawer"];
      goBackDrawer: ReturnType<typeof useDrawer>["goBack"];
      closeRegisteredDrawer: ReturnType<typeof useDrawer>["closeDrawer"];
      organizations: readonly AutomationOrganizationGraph[];
      hasEmailProvider: boolean;
      appBaseUrl: string;
      flags: UiFlags;
    },
  ) {
    super();
  }

  scope(): AutomationScope {
    return this.members.hostScope;
  }

  organization(): AutomationOrganization | undefined {
    const found = this.members.organizations.find(
      (one) => one.id === this.members.hostScope.organizationId,
    );
    return found === void 0 ? void 0 : { id: found.id, name: found.name, slug: found.slug };
  }

  team(): AutomationTeam | undefined {
    const teamId = this.members.hostScope.teamId;
    if (teamId === null) return void 0;
    for (const one of this.members.organizations) {
      const found = one.teams.find((candidate) => candidate.id === teamId);
      if (found) return { id: found.id, name: found.name, slug: found.slug };
    }
    return void 0;
  }

  project(): AutomationProject | undefined {
    return this.members.currentProject;
  }

  hasPermission(permission: string): boolean {
    return this.members.session.hasPermission(permission);
  }

  isQueryEditorEnabled(): boolean | undefined {
    return this.members.flags.flag(FrontendFlags.release_online_evaluations_editor);
  }

  route(): AutomationRouteReading {
    const { params, query } = this.members.uiRoute.reading();
    return { params, query };
  }

  setQuery(
    next: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void {
    this.members.uiRoute.setQuery(next, options);
  }

  navigate(to: string): void {
    this.members.navigation.navigate(to);
  }

  openDrawer(request: {
    drawer: AutomationDrawer;
    params?: Readonly<Record<string, string | undefined>>;
  }): void {
    openDrawerAddress({
      drawer: request.drawer,
      params: request.params,
      route: this.members.uiRoute,
    });
  }

  closeDrawer(): void {
    this.members.closeRegisteredDrawer();
  }

  /** The one sub-flow this family runs: the dataset module's own drawer, hands over and returns. */
  createDataset(handover: {
    created: (dataset: AutomationDatasetCreation) => void;
    returned: () => void;
  }): void {
    this.members.openRegisteredDrawer(AddOrEditDatasetRoutedDrawerToken, {
      onSuccess: (saved: { datasetId: string; columnTypes: DatasetColumns }) =>
        handover.created({ datasetId: saved.datasetId, columnTypes: saved.columnTypes }),
      onClose: () => {
        handover.returned();
        this.members.goBackDrawer();
      },
    });
  }

  /** Slack's connection drawer, handed over and returned like the dataset drawer. */
  createSlackConnection(handover: {
    created: (saved: SlackConnectionSaved) => void;
    returned: () => void;
  }): void {
    this.members.openRegisteredDrawer("slackConnection", {
      onSuccess: (saved: SlackConnectionSaved) => handover.created(saved),
      onClose: () => {
        handover.returned();
        this.members.goBackDrawer();
      },
    });
  }

  /** The deployment's public address, from the shell's injected config. */
  appBaseUrl(): string {
    return this.members.appBaseUrl;
  }

  hasEmailProvider(): boolean {
    return this.members.hasEmailProvider;
  }

  allowsInsecureLocalUrls(): boolean {
    return publicAllowsInsecureLocalUrls(readPublicAppConfig());
  }

  succeeded(notice: AutomationSuccessNotice): void {
    this.members.feedback.succeeded(notice);
  }

  warned(notice: AutomationSuccessNotice): void {
    this.members.feedback.warned(notice);
  }

  informed(notice: AutomationSuccessNotice): void {
    this.members.feedback.informed(notice);
  }

  failed(failure: AutomationFailureNotice): void {
    this.members.feedback.failed(failure);
  }

  describeFailure(failure: AutomationFailureNotice): string {
    return (
      failure.title ??
      resolveUiFailureCopy({ error: failure.error, fallbackTitle: failure.fallbackTitle }).title
    );
  }
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because that
 * is what `mounts.load` resolves.
 */
export default function AutomationHostMount({ children }: { children?: ReactNode }) {
  const { session, navigation, route, feedback } = useUiHostServices();
  const { organizationId, projectId } = useUiScope().activeScope();
  const scopeHost: UiScopeHost | undefined = useUiScope().scopeHost();
  const { openDrawer: openRegisteredDrawer, goBack, closeDrawer } = useDrawer();
  const deployment = useUiDeployment();
  const flags = useUiFlags();

  const hostScope = useMemo<AutomationScope>(
    () => ({ organizationId, teamId: scopeHost?.team()?.id ?? null, projectId }),
    [organizationId, projectId, scopeHost],
  );

  const project = useMemo<AutomationProject | undefined>(() => scopeHost?.project(), [scopeHost]);

  // Shares the tRPC cache entry with every other reader of this procedure, so
  // the graph is fetched once per page however many hosts want it.
  const graph = automationApi.organization.getScopeGraph.useQuery(
    {},
    { enabled: !!session.currentUser() },
  );
  const organizations = graph.data ?? NO_ORGANIZATIONS;

  const host = useMemo(
    () =>
      new HostServiceAutomationHost({
        hostScope,
        currentProject: project,
        session,
        navigation,
        uiRoute: route,
        feedback,
        openRegisteredDrawer,
        goBackDrawer: goBack,
        closeRegisteredDrawer: closeDrawer,
        organizations,
        hasEmailProvider: deployment.hasEmailProvider,
        appBaseUrl: deployment.appBaseUrl,
        flags,
      }),
    [
      hostScope,
      project,
      session,
      navigation,
      route,
      feedback,
      openRegisteredDrawer,
      goBack,
      closeDrawer,
      organizations,
      deployment.hasEmailProvider,
      deployment.appBaseUrl,
      flags,
    ],
  );

  return <AutomationHostProvider value={host}>{children}</AutomationHostProvider>;
}
