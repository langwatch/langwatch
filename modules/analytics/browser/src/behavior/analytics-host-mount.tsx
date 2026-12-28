/**
 * Analytics' answer to the port its screens declare: every method projects a
 * `@langwatch/browser-host` capability, so the module mounts it, not the
 * application. ARCHITECTURE.md §10.1.
 */

import { permissionSatisfiedBy } from "@langwatch/authorization";
import {
  useUiHostServices,
  useUiScope,
  type UiFeedback,
  type UiNavigation,
  type UiRoute,
  type UiSession,
} from "@langwatch/browser-host/capabilities";
import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { useLentOperations } from "@langwatch/browser-host/lent";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { LangyAskToken, type LangyAsk } from "@langwatch/langy-client";
import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

import { LiveAddress } from "../model/analytics-address-written.ts";
import {
  AnalyticsHostApi,
  AnalyticsHostProvider,
  type AnalyticsAlertAuthoring,
  type AnalyticsFailureNotice,
  type AnalyticsHostProject,
  type AnalyticsLangyAskRequest,
  type AnalyticsLangyChatStart,
  type AnalyticsLangyDraftAbout,
  type AnalyticsReleaseFlag,
  type AnalyticsRouteReading,
  type AnalyticsSuccessNotice,
} from "../model/analytics-host.ts";
import { automationDrawerAddress } from "../model/analytics-overlay-address.ts";
import { isPersonalProject } from "../model/analytics-personal-project.ts";
import { analyticsApi } from "./analytics-api.ts";

/** Main's cadence: a role changed elsewhere reaches the section within a focus. */
const GRANTS_STALE_TIME_MS = 30_000;

/** The shell's one-shot switch: specs/ai-gateway/governance/org-query-param-switch.feature. */
const ORGANIZATION_SWITCH_PARAM = "org";

function withOrganizationSwitch({
  path,
  organizationSlug,
}: {
  path: string;
  organizationSlug: string;
}): string {
  const [pathname = "", search = ""] = path.split("?");
  const query = new URLSearchParams(search);
  query.set(ORGANIZATION_SWITCH_PARAM, organizationSlug);
  return `${pathname}?${query.toString()}`;
}

class CapabilityAnalyticsHost extends AnalyticsHostApi {
  private readonly project_: AnalyticsHostProject | undefined;
  private readonly organizationId_: string | undefined;
  private readonly organizationName_: string | undefined;
  private readonly session: UiSession;
  private readonly flags: Readonly<Record<AnalyticsReleaseFlag, boolean | undefined>>;
  private readonly routeCapability: UiRoute;
  private readonly navigationCapability: UiNavigation;
  private readonly feedback: UiFeedback;
  private readonly langy: (() => Promise<LangyAsk>) | undefined;
  private readonly projectGrants: ReadonlyMap<string, ReadonlySet<string>>;
  private readonly askAbout: (projectId: string) => void;
  private readonly live: LiveAddress;

  constructor({
    project_,
    organizationId_,
    organizationName_,
    session,
    flags,
    routeCapability,
    navigationCapability,
    feedback,
    langy,
    projectGrants,
    askAbout,
    live,
  }: {
    project_: AnalyticsHostProject | undefined;
    organizationId_: string | undefined;
    organizationName_: string | undefined;
    session: UiSession;
    flags: Readonly<Record<AnalyticsReleaseFlag, boolean | undefined>>;
    routeCapability: UiRoute;
    navigationCapability: UiNavigation;
    feedback: UiFeedback;
    langy: (() => Promise<LangyAsk>) | undefined;
    projectGrants: ReadonlyMap<string, ReadonlySet<string>>;
    askAbout: (projectId: string) => void;
    live: LiveAddress;
  }) {
    super();
    this.project_ = project_;
    this.organizationId_ = organizationId_;
    this.organizationName_ = organizationName_;
    this.session = session;
    this.flags = flags;
    this.routeCapability = routeCapability;
    this.navigationCapability = navigationCapability;
    this.feedback = feedback;
    this.langy = langy;
    this.projectGrants = projectGrants;
    this.askAbout = askAbout;
    this.live = live;
  }

  project(): AnalyticsHostProject | undefined {
    return this.project_;
  }

  organizationId(): string | undefined {
    return this.organizationId_;
  }

  organizationName(): string | undefined {
    return this.organizationName_;
  }

  userId(): string | undefined {
    return this.session.currentUser()?.id;
  }

  hasPermission(permission: string): boolean {
    return this.session.hasPermission(permission);
  }

  /** By the reader's own standing in that project, organization admin included, manage too. */
  hasPermissionIn({ projectId, permission }: { projectId: string; permission: string }): boolean {
    const granted = this.projectGrants.get(projectId);
    if (!granted) {
      this.askAbout(projectId);
      return false;
    }
    return permissionSatisfiedBy({ granted, requested: permission });
  }

  isSettled(): boolean {
    return this.session.isSettled();
  }

  featureFlag(flag: AnalyticsReleaseFlag): boolean | undefined {
    return this.flags[flag];
  }

  route(): AnalyticsRouteReading {
    const reading = this.routeCapability.reading();
    return { params: reading.params, query: reading.query };
  }

  override addressNow(): AnalyticsRouteReading {
    return this.live.now(this.route());
  }

  pathname(): string {
    return this.routeCapability.reading().pathname ?? "";
  }

  setQuery(
    next: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void {
    this.live.wrote({ from: this.route(), query: next });
    this.routeCapability.setQuery(next, options);
  }

  navigate(to: string, options?: { replace?: boolean }): void {
    this.live.navigated();
    if (options?.replace) this.navigationCapability.replace(to);
    else this.navigationCapability.navigate(to);
  }

  /**
   * The shell selects the organization, clears the team and project left behind,
   * then strips it.
   */
  switchOrganization({ organizationSlug, path }: { organizationSlug: string; path: string }): void {
    this.navigate(withOrganizationSwitch({ path, organizationSlug }));
  }

  openAutomationDrawer(request: AnalyticsAlertAuthoring): void {
    const current = this.addressNow().query;
    this.setQuery(automationDrawerAddress({ current, ...request }));
  }

  succeeded(notice: AnalyticsSuccessNotice): void {
    this.feedback.succeeded(notice);
  }

  failed(failure: AnalyticsFailureNotice): void {
    this.feedback.failed(failure);
  }

  /** Through what Langy lends by token; with Langy not installed nothing is lent. */
  askLangy(request: AnalyticsLangyAskRequest): void {
    if (!this.langy) return;
    void this.langy().then((langy) => langy.ask(request));
  }

  showLangy(about: AnalyticsLangyDraftAbout | null): void {
    if (!this.langy) return;
    void this.langy().then((langy) => langy.onScreen(about));
  }

  startLangyChat(start: AnalyticsLangyChatStart): void {
    if (!this.langy) return;
    // The board this chat is about is already made; a chat Langy cannot start changes nothing.
    void this.langy()
      .then((langy) => langy.startChat(start))
      .catch(() => void 0);
  }
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because
 * that is what `mounts.load` resolves.
 */
export default function AnalyticsHostMount({ children }: { children?: ReactNode }) {
  const { session, navigation, route, feedback } = useUiHostServices();
  const langy = useLentOperations(LangyAskToken);
  // Read as primitives: the flags service hands a new object on every render.
  const uiFlags = useUiFlags();
  const dashboardsFlag = uiFlags.flag(FrontendFlags.release_dashboards);
  const langyFlag = uiFlags.flag(FrontendFlags.release_langy_enabled);
  const { organizationId, projectId } = useUiScope().activeScope();
  const scopeProject = session.snapshot().scope.project;
  const scopeProjectId = scopeProject?.id;
  const scopeProjectSlug = scopeProject?.slug;
  const scopeProjectName = scopeProject?.name;
  const scopeOrganizationName = session.snapshot().scope.organization?.name;
  const scopeProjectKind = scopeProject?.kind;

  const firstMessage = analyticsApi.project.getHasFirstMessage.useQuery(
    { projectId: scopeProjectId ?? "" },
    { enabled: scopeProjectId !== void 0 },
  );
  // Unknown until the project answers: no setup prompt flashes over a project with traces.
  const hasFirstMessage = firstMessage.data?.firstMessage ?? true;
  const scopeGraph = analyticsApi.organization.getScopeGraph.useQuery(
    {},
    { enabled: session.currentUser() !== null && scopeProjectId !== void 0 },
  );
  const isPersonal = isPersonalProject({ graph: scopeGraph.data ?? [], projectId: scopeProjectId });

  // Only the projects a section asked about are read, never every project in the organization.
  const [askedProjectIds, setAskedProjectIds] = useState<readonly string[]>([]);
  const askAbout = useCallback(
    (askedProjectId: string) => {
      if (askedProjectIds.includes(askedProjectId)) return;
      // Deferred: a section asks while rendering, when setting this mount's state is refused.
      queueMicrotask(() =>
        setAskedProjectIds((asked) =>
          asked.includes(askedProjectId) ? asked : [...asked, askedProjectId],
        ),
      );
    },
    [askedProjectIds],
  );
  const standings = analyticsApi.useQueries((t) =>
    askedProjectIds.map((askedProjectId) =>
      t.authz.effectivePermissions(
        { projectId: askedProjectId },
        { staleTime: GRANTS_STALE_TIME_MS },
      ),
    ),
  );
  const landed = askedProjectIds.flatMap((askedProjectId, index) => {
    const permissions = standings[index]?.data?.permissions;
    return permissions ? [[askedProjectId, permissions] as const] : [];
  });
  // useQueries answers a new array every render, so the grants are keyed on what landed.
  const landedKey = JSON.stringify(landed);
  const projectGrants = useMemo(
    () =>
      new Map(
        landed.map(
          ([askedProjectId, permissions]) => [askedProjectId, new Set(permissions)] as const,
        ),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [landedKey],
  );

  // Primitive dependencies only, so the host stays the SAME object across
  // renders that carry the same reading.
  const [live] = useState(() => new LiveAddress());
  const host = useMemo(
    () =>
      new CapabilityAnalyticsHost({
        project_:
          scopeProjectId !== void 0 && scopeProjectId === projectId
            ? {
                id: scopeProjectId,
                slug: scopeProjectSlug ?? "",
                name: scopeProjectName ?? "",
                hasFirstMessage,
                isPersonal,
                ...(scopeProjectKind ? { kind: scopeProjectKind } : {}),
              }
            : void 0,
        organizationId_: organizationId ?? void 0,
        organizationName_: scopeOrganizationName,
        session,
        flags: { release_dashboards: dashboardsFlag, release_langy_enabled: langyFlag },
        routeCapability: route,
        navigationCapability: navigation,
        feedback,
        langy,
        projectGrants,
        askAbout,
        live,
      }),
    [
      scopeProjectId,
      scopeProjectSlug,
      scopeProjectName,
      scopeProjectKind,
      hasFirstMessage,
      isPersonal,
      projectId,
      organizationId,
      scopeOrganizationName,
      session,
      dashboardsFlag,
      langyFlag,
      route,
      navigation,
      feedback,
      langy,
      projectGrants,
      askAbout,
      live,
    ],
  );
  // Each commit tells the mount's hosts where the reader is now, before any awaiting store resumes.
  useLayoutEffect(() => {
    live.drew(host.route());
  }, [live, host]);
  return <AnalyticsHostProvider value={host}>{children}</AnalyticsHostProvider>;
}
