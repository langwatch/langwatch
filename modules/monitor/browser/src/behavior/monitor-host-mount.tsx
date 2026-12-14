/**
 * Monitor's answer to the port its screen declares: every method projects a
 * `@langwatch/browser-host` host service, `copyTargets` included: organization
 * lends those. ARCHITECTURE.md §10.1.
 */

import {
  useUiHostServices,
  useUiCopyTargets,
  useUiScope,
  type UiCopyTargets,
  type UiFeedback,
  type UiNavigation,
  type UiRoute,
  type UiSession,
} from "@langwatch/browser-host/capabilities";
import { type UiFlags, useUiFlags } from "@langwatch/browser-host/feature-flag";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { useMemo, type ReactNode } from "react";

import {
  MonitorHostApi,
  MonitorHostProvider,
  type MonitorCopyTarget,
  type MonitorFailureNotice,
  type MonitorOverlayRequest,
  type MonitorRouteReading,
  type MonitorScope,
  type MonitorSuccessNotice,
} from "../model/monitor-host.ts";

class HostServiceMonitorHost extends MonitorHostApi {
  private readonly hostScope: MonitorScope;
  private readonly session: UiSession;
  private readonly lent: UiCopyTargets;
  private readonly navigation: UiNavigation;
  private readonly uiRoute: UiRoute;
  private readonly feedback: UiFeedback;
  private readonly flags: UiFlags;

  constructor({
    hostScope,
    session,
    lent,
    navigation,
    uiRoute,
    feedback,
    flags,
  }: {
    hostScope: MonitorScope;
    session: UiSession;
    lent: UiCopyTargets;
    navigation: UiNavigation;
    uiRoute: UiRoute;
    feedback: UiFeedback;
    flags: UiFlags;
  }) {
    super();
    this.hostScope = hostScope;
    this.session = session;
    this.lent = lent;
    this.navigation = navigation;
    this.uiRoute = uiRoute;
    this.feedback = feedback;
    this.flags = flags;
  }

  scope(): MonitorScope {
    return this.hostScope;
  }

  hasPermission(permission: string): boolean {
    return this.session.hasPermission(permission);
  }

  /** Organization's lent targets; no answer yet is no target (§10.1, array port). */
  copyTargets(): readonly MonitorCopyTarget[] {
    return (this.lent.targets("evaluations:manage") ?? []).map((target) => ({
      id: target.projectId,
      name: target.label,
      canCreate: target.mayCreate,
    }));
  }

  timeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  route(): MonitorRouteReading {
    const { params, query } = this.uiRoute.reading();
    return { params, query };
  }

  navigate(to: string): void {
    this.navigation.navigate(to);
  }

  isEditorEnabled(): boolean | undefined {
    return this.flags.flag(FrontendFlags.release_online_evaluations_editor);
  }

  isMicrobatchEnabled(): boolean | undefined {
    return this.flags.flag(FrontendFlags.release_online_evaluations_microbatch);
  }

  openOverlay(request: MonitorOverlayRequest): void {
    const next: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(this.uiRoute.reading().query)) {
      next[key] = key.startsWith("drawer.") ? void 0 : value;
    }
    next["drawer.open"] = request.drawer;
    for (const [key, value] of Object.entries(request.params ?? {})) next[`drawer.${key}`] = value;
    this.uiRoute.setQuery(next);
  }

  succeeded(notice: MonitorSuccessNotice): void {
    this.feedback.succeeded(notice);
  }

  failed(failure: MonitorFailureNotice): void {
    this.feedback.failed(failure);
  }
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because that
 * is what `mounts.load` resolves.
 */
export default function MonitorHostMount({ children }: { children?: ReactNode }) {
  const { session, navigation, route, feedback } = useUiHostServices();
  const lent = useUiCopyTargets();
  const scopeHost = useUiScope().scopeHost();
  const flags = useUiFlags();

  const hostScope = useMemo<MonitorScope>(
    () => ({ projectId: scopeHost?.project()?.id, projectSlug: scopeHost?.project()?.slug }),
    [scopeHost],
  );

  const host = useMemo(
    () =>
      new HostServiceMonitorHost({
        hostScope,
        session,
        lent,
        navigation,
        uiRoute: route,
        feedback,
        flags,
      }),
    [hostScope, session, lent, navigation, route, feedback, flags],
  );

  return <MonitorHostProvider value={host}>{children}</MonitorHostProvider>;
}
