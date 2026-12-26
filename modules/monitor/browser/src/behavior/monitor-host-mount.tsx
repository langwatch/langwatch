/**
 * Monitor's answer to the port its screen declares: every method projects a
 * `@langwatch/browser-host` host service, `copyTargets` included: organization
 * lends those. ARCHITECTURE.md §10.1.
 */

import {
  useUiHostServices,
  useUiCopyTargets,
  useUiDeployment,
  useUiScope,
  type UiCopyTargets,
  type UiFeedback,
  type UiNavigation,
  type UiRoute,
  type UiSession,
} from "@langwatch/browser-host/capabilities";
import { setFlowCallbacks, useDrawer } from "@langwatch/browser-host/drawer";
import { type UiFlags, useUiFlags } from "@langwatch/browser-host/feature-flag";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { AddDatasetRecordDrawerToken, type DatasetRowValues } from "@langwatch/trace-client";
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
import { monitorApi } from "./monitor-api.ts";

/** How long the free list's answer is kept: an admin who accepts the price refreshes it. */
const FREE_LIST_STALE_MS = 5 * 60_000;

/** The drawers a new evaluator is written and saved in. */
const EVALUATOR_CREATE_DRAWERS = ["evaluatorEditor", "codeEvaluatorEditor"];

class HostServiceMonitorHost extends MonitorHostApi {
  private readonly hostScope: MonitorScope;
  private readonly session: UiSession;
  private readonly lent: UiCopyTargets;
  private readonly navigation: UiNavigation;
  private readonly uiRoute: UiRoute;
  private readonly feedback: UiFeedback;
  private readonly flags: UiFlags;
  private readonly isPriced: boolean;
  private readonly drawer: ReturnType<typeof useDrawer>;

  constructor({
    hostScope,
    session,
    lent,
    navigation,
    uiRoute,
    feedback,
    flags,
    isPriced,
    drawer,
  }: {
    hostScope: MonitorScope;
    session: UiSession;
    lent: UiCopyTargets;
    navigation: UiNavigation;
    uiRoute: UiRoute;
    feedback: UiFeedback;
    flags: UiFlags;
    isPriced: boolean;
    drawer: ReturnType<typeof useDrawer>;
  }) {
    super();
    this.hostScope = hostScope;
    this.session = session;
    this.lent = lent;
    this.navigation = navigation;
    this.uiRoute = uiRoute;
    this.feedback = feedback;
    this.flags = flags;
    this.isPriced = isPriced;
    this.drawer = drawer;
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

  isPiiPriced(): boolean {
    return this.isPriced;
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

  createEvaluator({ onCreated, inputs }: Parameters<MonitorHostApi["createEvaluator"]>[0]): void {
    const onSave = (evaluator: { id: string }) => {
      this.drawer.closeDrawer();
      onCreated(evaluator.id);
      // Tells the editor drawer this flow has moved on, so it does not go back a step.
      return true;
    };
    this.drawer.openDrawer("evaluatorCategorySelector", undefined, { resetStack: true });
    for (const drawer of EVALUATOR_CREATE_DRAWERS) setFlowCallbacks(drawer, { onSave });
    // A workflow's opens the studio once saved, unless its opener takes over.
    setFlowCallbacks("workflowSelectorForEvaluator", {
      onCreated: onSave,
      readInputs: () => inputs,
    });
  }

  addToDataset(rows: readonly DatasetRowValues[]): void {
    // Kept for the whole flow: creating a dataset leaves the drawer and comes back to it.
    setFlowCallbacks(AddDatasetRecordDrawerToken, { readRows: () => rows });
    this.drawer.openDrawer(AddDatasetRecordDrawerToken, { isFromRows: true }, { resetStack: true });
  }

  succeeded(notice: MonitorSuccessNotice): void {
    this.feedback.succeeded(notice);
  }

  failed(failure: MonitorFailureNotice): void {
    this.feedback.failed(failure);
  }
}

/**
 * Whether PII detection is charged for: on Cloud, unless the organization is on the free list and
 * Data privacy says LangWatch still pays. Any other answer, or none yet, asks the price.
 */
function usePiiPriced(projectId: string | undefined): boolean {
  const flags = useUiFlags();
  const { isSaaS } = useUiDeployment();
  const isOnFreeList =
    isSaaS && flags.flag(FrontendFlags.release_pii_redaction_model_free) === true;
  const snapshot = monitorApi.dataPrivacy.getSnapshot.useQuery(
    { projectId: projectId ?? "" },
    { enabled: isOnFreeList && !!projectId, staleTime: FREE_LIST_STALE_MS },
  );
  if (!isOnFreeList) return isSaaS;
  const financing = snapshot.data?.piiModelFinancing?.kind;
  return financing !== "financed" && financing !== "kept_free";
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
  const drawer = useDrawer();

  const hostScope = useMemo<MonitorScope>(
    () => ({
      projectId: scopeHost?.project()?.id,
      projectSlug: scopeHost?.project()?.slug,
      organizationId: scopeHost?.organization()?.id,
    }),
    [scopeHost],
  );
  const isPriced = usePiiPriced(hostScope.projectId);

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
        isPriced,
        drawer,
      }),
    [hostScope, session, lent, navigation, route, feedback, flags, isPriced, drawer],
  );

  return <MonitorHostProvider value={host}>{children}</MonitorHostProvider>;
}
