/**
 * API Key's answer to the port its three screens declare, over
 * `@langwatch/browser-host` host services, this family's own `organization.getAll`
 * query, and the CLI device-flow's own REST doors. ARCHITECTURE.md §10.1.
 */

import { useUiAddress } from "@langwatch/browser-host/address";
import {
  useUiHostServices,
  useUiDeployment,
  useUiScope,
} from "@langwatch/browser-host/capabilities";
import type { UiDrawerToken } from "@langwatch/browser-host/declarations";
import { useDrawer } from "@langwatch/browser-host/drawer";
import { BrowserUiStorage } from "@langwatch/browser-host/storage";
import { useMemo, type ReactNode } from "react";

import {
  ApiKeyHostApi,
  ApiKeyHostProvider,
  type ApiKeyActor,
  type ApiKeyAvailableScopes,
  type ApiKeyFailureNotice,
  type ApiKeyHostScope,
  type ApiKeyOrganization,
  type ApiKeyRouteReading,
  type ApiKeySessionStatus,
  type ApiKeySuccessNotice,
  type CliDeviceActionResult,
  type CliDeviceApproval,
  type CliDeviceCodeLookup,
} from "../model/api-key-host.ts";
import { useApiKeyOrganizationGraph } from "./api-key-organization-graph.ts";
import { approveCliDeviceCode, denyCliDeviceCode, lookupCliDeviceCode } from "./cli-device-flow.ts";

/** Onboarding's first-touch store, on the device so a sign-up in another tab still reads it. */
const LEAD_SOURCE_STORAGE_KEY = "lw_attrib.leadSource";
const LEAD_SOURCE_STORAGE = new BrowserUiStorage();

/**
 * The one DOM ability neither port's capabilities carry: writing to the
 * clipboard. Mirrors `@langwatch/browser-host`'s own `CopyButton`, which
 * touches `navigator.clipboard` the same way rather than through a port.
 */
export async function writeToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Where a minted key is used when the deployment names no address of its own. */
const DEFAULT_API_ENDPOINT = "https://app.langwatch.ai";

/**
 * The `#...` part of the address, without the hash. The screen re-scrolls to
 * `api-key-<id>` after its keys query resolves; `UiRoute` carries no fragment.
 */
function fragmentOf(address: string): string {
  const hash = address.indexOf("#");
  return hash === -1 ? "" : address.slice(hash + 1);
}

/**
 * Three states from two answers, order matters: `/cli/auth` bounces a
 * signed-out reader through SSO, so reading "not signed in" one render too
 * early would round-trip a signed-in reader.
 */
function sessionStatusOf(hasActor: boolean, isSettled: boolean): ApiKeySessionStatus {
  if (hasActor) return "authenticated";
  return isSettled ? "unauthenticated" : "loading";
}

class HostServiceApiKeyHost extends ApiKeyHostApi {
  constructor(
    private readonly deps: {
      activeScopeIds: { organizationId: string | undefined; projectId: string | undefined };
      graph: ReturnType<typeof useApiKeyOrganizationGraph>;
      actor: ApiKeyActor;
      hasPermission: (permission: string) => boolean;
      isSettled: boolean;
      reading: {
        params: Readonly<Record<string, string | undefined>>;
        query: Readonly<Record<string, string | undefined>>;
      };
      fragment: string;
      setQuery: (
        next: Readonly<Record<string, string | undefined>>,
        options?: { replace?: boolean },
      ) => void;
      navigate: (to: string) => void;
      replace: (to: string) => void;
      /** Whoever owns sign-out ends the session and takes the reader off this page. */
      signOut: () => Promise<void>;
      succeeded: (notice: ApiKeySuccessNotice) => void;
      failed: (failure: ApiKeyFailureNotice) => void;
      openDrawer: ReturnType<typeof useDrawer>["openDrawer"];
      apiEndpoint: string;
    },
  ) {
    super();
  }

  scope(): ApiKeyHostScope {
    const { activeScopeIds, graph } = this.deps;
    return {
      organizationId: activeScopeIds.organizationId,
      organizationName: graph.organization?.name,
      teamId: graph.activeProject?.teamId,
      projectId: activeScopeIds.projectId,
      projectName: graph.activeProject?.project.name,
      projectSlug: graph.activeProject?.project.slug,
    };
  }

  hasPermission(permission: string): boolean {
    return this.deps.hasPermission(permission);
  }

  availableScopes(): ApiKeyAvailableScopes {
    return this.deps.graph.availableScopes;
  }

  organizations(): ApiKeyOrganization[] | undefined {
    return this.deps.graph.hostOrganizations;
  }

  currentUser(): ApiKeyActor {
    return this.deps.actor;
  }

  sessionStatus(): ApiKeySessionStatus {
    return sessionStatusOf(this.deps.actor !== null, this.deps.isSettled);
  }

  apiEndpoint(): string {
    return this.deps.apiEndpoint;
  }

  route(): ApiKeyRouteReading {
    return { ...this.deps.reading, fragment: this.deps.fragment };
  }

  setQuery(
    next: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void {
    this.deps.setQuery(next, options);
  }

  replace(to: string): void {
    this.deps.replace(to);
  }

  navigate(to: string): void {
    this.deps.navigate(to);
  }

  succeeded(notice: ApiKeySuccessNotice): void {
    this.deps.succeeded(notice);
  }

  failed(failure: ApiKeyFailureNotice): void {
    this.deps.failed(failure);
  }

  async copyToClipboard(request: {
    text: string;
    succeeded: ApiKeySuccessNotice;
  }): Promise<boolean> {
    const ok = await writeToClipboard(request.text);
    if (ok) this.deps.succeeded(request.succeeded);
    return ok;
  }

  signOut(): void {
    void this.deps.signOut();
  }

  recordLeadSourceIfAbsent(source: string): void {
    // Attribution is a nicety: the device store swallows a refusal rather than failing the screen.
    if (LEAD_SOURCE_STORAGE.read(LEAD_SOURCE_STORAGE_KEY) !== undefined) return;
    LEAD_SOURCE_STORAGE.write(LEAD_SOURCE_STORAGE_KEY, source);
  }

  openDrawerByToken<Props>(drawer: UiDrawerToken<Props>, props?: Partial<Props>): void {
    this.deps.openDrawer(drawer, props);
  }

  lookupDeviceCode(userCode: string): Promise<CliDeviceCodeLookup> {
    return lookupCliDeviceCode(userCode);
  }

  approveDeviceCode(approval: CliDeviceApproval): Promise<CliDeviceActionResult> {
    return approveCliDeviceCode(approval);
  }

  denyDeviceCode(userCode: string): Promise<CliDeviceActionResult> {
    return denyCliDeviceCode(userCode);
  }
}

export default function ApiKeyHostMount({ children }: { children?: ReactNode }) {
  const { session, route, feedback, navigation } = useUiHostServices();
  const apiEndpoint = useUiDeployment().appBaseUrl || DEFAULT_API_ENDPOINT;
  const activeScope = useUiScope().activeScope();
  const address = useUiAddress();
  const { openDrawer } = useDrawer();
  const graph = useApiKeyOrganizationGraph({
    organizationId: activeScope.organizationId ?? void 0,
    projectId: activeScope.projectId ?? void 0,
  });
  const sessionActor = session.currentUser();
  const reading = route.reading();

  const host = useMemo(
    () =>
      new HostServiceApiKeyHost({
        activeScopeIds: {
          organizationId: activeScope.organizationId ?? void 0,
          projectId: activeScope.projectId ?? void 0,
        },
        graph,
        actor: sessionActor ? { id: sessionActor.id } : null,
        hasPermission: (permission) => session.hasPermission(permission),
        isSettled: session.isSettled(),
        reading: { params: reading.params, query: reading.query },
        fragment: fragmentOf(address),
        setQuery: (next, options) => route.setQuery(next, options),
        navigate: (to) => navigation.navigate(to),
        replace: (to) => navigation.replace(to),
        signOut: () => session.signOut(),
        succeeded: (notice) => feedback.succeeded(notice),
        failed: (failure) => feedback.failed(failure),
        openDrawer,
        apiEndpoint,
      }),
    [
      apiEndpoint,
      activeScope.organizationId,
      activeScope.projectId,
      graph,
      sessionActor,
      session,
      reading,
      address,
      route,
      navigation,
      feedback,
      openDrawer,
    ],
  );

  return <ApiKeyHostProvider value={host}>{children}</ApiKeyHostProvider>;
}
