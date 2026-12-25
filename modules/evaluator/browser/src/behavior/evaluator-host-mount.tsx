/**
 * Evaluator's answer to the port its screens declare: every method projects
 * a `@langwatch/browser-host` host service, so the module mounts it, not the
 * application. ARCHITECTURE.md §10.1.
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
  EvaluatorHostApi,
  EvaluatorHostProvider,
  type EvaluatorCopyTarget,
  type EvaluatorFailureNotice,
  type EvaluatorOverlayRequest,
  type EvaluatorRouteReading,
  type EvaluatorScope,
  type EvaluatorSuccessNotice,
} from "../model/evaluator-host.ts";

class HostServiceEvaluatorHost extends EvaluatorHostApi {
  private readonly hostScope: EvaluatorScope;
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
    hostScope: EvaluatorScope;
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

  scope(): EvaluatorScope {
    return this.hostScope;
  }

  hasPermission(permission: string): boolean {
    return this.session.hasPermission(permission);
  }

  /** Organization's lent targets; no answer yet is no target (§10.1, array port). */
  copyTargets(): readonly EvaluatorCopyTarget[] {
    return (this.lent.targets("evaluations:manage") ?? []).map((target) => ({
      id: target.projectId,
      name: target.label,
      canCreate: target.mayCreate,
    }));
  }

  route(): EvaluatorRouteReading {
    const { params, query } = this.uiRoute.reading();
    return { params, query };
  }

  setQuery(
    next: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void {
    this.uiRoute.setQuery(next, options);
  }

  openOverlay(request: EvaluatorOverlayRequest): void {
    const next: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(this.uiRoute.reading().query)) {
      next[key] = key.startsWith("drawer.") ? void 0 : value;
    }
    next["drawer.open"] = request.drawer;
    for (const [key, value] of Object.entries(request.params ?? {})) next[`drawer.${key}`] = value;
    this.uiRoute.setQuery(next);
  }

  navigate(to: string): void {
    this.navigation.navigate(to);
  }

  hasEvaluatorPages(): boolean | undefined {
    return this.flags.flag(FrontendFlags.release_online_evaluations_editor);
  }

  succeeded(notice: EvaluatorSuccessNotice): void {
    this.feedback.succeeded(notice);
  }

  failed(failure: EvaluatorFailureNotice): void {
    this.feedback.failed(failure);
  }
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because that
 * is what `mounts.load` resolves.
 */
export default function EvaluatorHostMount({ children }: { children?: ReactNode }) {
  const { session, navigation, route, feedback } = useUiHostServices();
  const flags = useUiFlags();
  const lent = useUiCopyTargets();
  const { projectId } = useUiScope().activeScope();
  const scopeHost = useUiScope().scopeHost();

  const hostScope = useMemo<EvaluatorScope>(
    () => ({ projectId: projectId ?? undefined, projectSlug: scopeHost?.project()?.slug }),
    [projectId, scopeHost],
  );

  const host = useMemo(
    () =>
      new HostServiceEvaluatorHost({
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

  return <EvaluatorHostProvider value={host}>{children}</EvaluatorHostProvider>;
}
