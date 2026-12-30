/**
 * What an analytics test mounts instead of an application: a double for
 * `AnalyticsHostApi` plus the Chakra provider. Notices, navigations and
 * query writes are RECORDED, not performed, so tests assert what the screen SAID.
 */

import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import { useState, type ReactElement, type ReactNode } from "react";

import {
  AnalyticsHostApi,
  AnalyticsHostProvider,
  type AnalyticsAlertAuthoring,
  type AnalyticsFailureNotice,
  type AnalyticsHostProject,
  type AnalyticsLangyAskRequest,
  type AnalyticsLangyChatStart,
  type AnalyticsLangyDraftAbout,
  type AnalyticsRouteReading,
  type AnalyticsSuccessNotice,
} from "./model/analytics-host.ts";

export type StubAnalyticsHostOptions = {
  project?: AnalyticsHostProject | undefined;
  organizationId?: string | undefined;
  /** "Acme" unless a test says otherwise. */
  organizationName?: string | undefined;
  /** The signed-in member; "user-1" unless a test says otherwise. */
  userId?: string | undefined;
  permissions?: readonly string[];
  /** Grants in projects other than the one in scope, by project id; none unless named. */
  projectPermissions?: Readonly<Record<string, readonly string[]>>;
  /** Whether the grants have arrived; settled unless a test says otherwise. */
  settled?: boolean;
  /** A flag named here answers its value, `undefined` included; any other is off. */
  flags?: Readonly<Record<string, boolean | undefined>>;
  route?: AnalyticsRouteReading;
  /** The path the reader is on; empty unless a test says otherwise. */
  pathname?: string;
};

/** A member who reads and edits analytics; a test of a narrower role names its own grants. */
export const ANALYTICS_MEMBER_PERMISSIONS: readonly string[] = [
  "analytics:view",
  "analytics:create",
  "analytics:update",
  "analytics:delete",
  "cost:view",
  "traces:view",
];

/** A host that answers from fixtures and records everything it is told. */
export class StubAnalyticsHost extends AnalyticsHostApi {
  readonly successes: AnalyticsSuccessNotice[] = [];
  readonly failures: AnalyticsFailureNotice[] = [];
  readonly navigations: string[] = [];
  /** The navigations that left no history entry to come back to. */
  readonly replacements: string[] = [];
  readonly queries: Readonly<Record<string, string | undefined>>[] = [];
  readonly alertAuthorings: AnalyticsAlertAuthoring[] = [];
  readonly langyAsks: AnalyticsLangyAskRequest[] = [];
  /** What the screens told Langy is on screen, in order. */
  readonly langyScreens: (AnalyticsLangyDraftAbout | null)[] = [];
  /** The new chats the screens had Langy start, in order. */
  readonly langyChats: AnalyticsLangyChatStart[] = [];
  /** The organizations the screens switched to, and the address each opened there. */
  readonly organizationSwitches: { organizationSlug: string; path: string }[] = [];

  constructor(private readonly options: StubAnalyticsHostOptions = {}) {
    super();
  }

  project(): AnalyticsHostProject | undefined {
    return "project" in this.options
      ? this.options.project
      : {
          id: "proj-1",
          slug: "test-project",
          name: "Test Project",
          hasFirstMessage: true,
        };
  }

  organizationId(): string | undefined {
    return "organizationId" in this.options ? this.options.organizationId : "org-1";
  }

  organizationName(): string | undefined {
    return "organizationName" in this.options ? this.options.organizationName : "Acme";
  }

  userId(): string | undefined {
    return "userId" in this.options ? this.options.userId : "user-1";
  }

  hasPermission(permission: string): boolean {
    return (this.options.permissions ?? ANALYTICS_MEMBER_PERMISSIONS).includes(permission);
  }

  hasPermissionIn({ projectId, permission }: { projectId: string; permission: string }): boolean {
    return (this.options.projectPermissions?.[projectId] ?? []).includes(permission);
  }

  isSettled(): boolean {
    return this.options.settled ?? true;
  }

  featureFlag(flag: string): boolean | undefined {
    const flags = this.options.flags ?? {};
    return flag in flags ? flags[flag] : false;
  }

  route(): AnalyticsRouteReading {
    return this.options.route ?? { params: {}, query: {} };
  }

  pathname(): string {
    return this.options.pathname ?? "";
  }

  setQuery(next: Readonly<Record<string, string | undefined>>): void {
    this.queries.push(next);
  }

  navigate(to: string, options?: { replace?: boolean }): void {
    this.navigations.push(to);
    if (options?.replace) this.replacements.push(to);
  }

  switchOrganization(target: { organizationSlug: string; path: string }): void {
    this.organizationSwitches.push(target);
  }

  openAutomationDrawer(request: AnalyticsAlertAuthoring): void {
    this.alertAuthorings.push(request);
  }

  succeeded(notice: AnalyticsSuccessNotice): void {
    this.successes.push(notice);
  }

  failed(failure: AnalyticsFailureNotice): void {
    this.failures.push(failure);
  }

  askLangy(request: AnalyticsLangyAskRequest): void {
    this.langyAsks.push(request);
  }

  showLangy(about: AnalyticsLangyDraftAbout | null): void {
    this.langyScreens.push(about);
  }

  startLangyChat(start: AnalyticsLangyChatStart): void {
    this.langyChats.push(start);
  }

  /** The last query write, which is what an address assertion is about. */
  get lastQuery(): Readonly<Record<string, string | undefined>> | undefined {
    return this.queries.at(-1);
  }
}

/** The providers every analytics component needs before it can render. */
export function AnalyticsTestHarness({
  host,
  children,
}: {
  host: AnalyticsHostApi;
  children: ReactNode;
}) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <DesignSystemProvider forcedTheme="light">
      <QueryClientProvider client={queryClient}>
        <AnalyticsHostProvider value={host}>{children}</AnalyticsHostProvider>
      </QueryClientProvider>
    </DesignSystemProvider>
  );
}

/** Renders one element inside the harness and hands back the host it recorded on. */
export function renderWithAnalyticsHost(
  element: ReactElement,
  options: StubAnalyticsHostOptions = {},
): RenderResult & { host: StubAnalyticsHost } {
  const host = new StubAnalyticsHost(options);
  return {
    ...render(<AnalyticsTestHarness host={host}>{element}</AnalyticsTestHarness>),
    host,
  };
}
