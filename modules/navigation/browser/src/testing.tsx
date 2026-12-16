/** Stub host for tests; built from partial reading with fail-closed defaults */

import type { ReleaseFlagToken, UiDrawerToken } from "@langwatch/browser-host/declarations";
import type {
  NavigationDeployment,
  NavigationFlagReading,
  NavigationOpsAccess,
  NavigationOrganization,
  NavigationPlanReading,
  NavigationProject,
  NavigationScopeWrite,
  NavigationSupportChat,
  NavigationTeam,
  NavigationUser,
} from "@langwatch/navigation-contract";
import type { ReactNode } from "react";

import {
  NavigationHost,
  NavigationHostProvider,
  type NavigationAccountMenu,
  type NavigationCommandBar,
  type NavigationHistoryAction,
  type NavigationLangy,
} from "./model/navigation-host.ts";

export type StubNavigationReadings = {
  organizations?: NavigationOrganization[];
  organization?: NavigationOrganization;
  project?: NavigationProject;
  team?: NavigationTeam;
  openableTeams?: readonly NavigationTeam[];
  isLoading?: boolean;
  /** A convenience over `currentUser` for a suite that names only the id. */
  currentUserId?: string;
  currentUser?: NavigationUser;
  organizationRole?: string;
  rememberedProjectSlug?: string;
  historyAction?: NavigationHistoryAction;
  permissions?: readonly string[];
  /** Held across the organization on top of `permissions`, as the session's own read adds them. */
  organizationPermissions?: readonly string[];
  flags?: Readonly<Record<string, NavigationFlagReading>>;
  waiting?: ReactNode;
  notFound?: ReactNode;
  /** What organization draws for a member refused a team or a project. */
  teamAccessWaiting?: (input: { organizationName: string; projectSlug?: string }) => ReactNode;
  pathname?: string;
  search?: string;
  projectParam?: string;
  /** Defaults to `projectParam`; name it explicitly, even as undefined, for a reserved word. */
  projectSlugFromAddress?: string | undefined;
  catchAllPath?: string;
  deployment?: Partial<NavigationDeployment>;
  plan?: Partial<NavigationPlanReading>;
  opsAccess?: Partial<NavigationOpsAccess>;
  commandBar?: NavigationCommandBar | null;
  langy?: NavigationLangy | null;
  /** Room the docked assistant holds beside the content card; 0 when it is closed. */
  langyDockInset?: number;
  supportChat?: NavigationSupportChat | null;
  accountMenu?: NavigationAccountMenu | null;
};

export type StubNavigationActions = {
  replace?: (to: string) => void;
  navigate?: (to: string) => void;
  back?: () => void;
  rememberScope?: (write: NavigationScopeWrite) => void;
  signOut?: () => void;
  setDocumentTitle?: (title: string) => void;
  openDrawer?: (drawer: string, params?: Record<string, string>) => void;
  openDrawerByToken?: (drawer: UiDrawerToken<never>, props?: object) => void;
};

const SELF_HOSTED_PRODUCTION: NavigationDeployment = {
  isSaaS: false,
  hasCloudOps: false,
  isDevelopment: false,
  hasNlpService: true,
  hasLangevals: true,
};

const FREE_PLAN: NavigationPlanReading = {
  isEnterprise: false,
  isLoading: false,
  isLiteMember: false,
};

const NO_OPS_ACCESS: NavigationOpsAccess = { hasAccess: false, isAdmin: false };

export class StubNavigationHost extends NavigationHost {
  static create(
    readings: StubNavigationReadings = {},
    actions: StubNavigationActions = {},
  ): StubNavigationHost {
    return new StubNavigationHost(readings, actions);
  }

  private constructor(
    private readonly readings: StubNavigationReadings,
    private readonly actions: StubNavigationActions,
  ) {
    super();
  }

  organizations(): NavigationOrganization[] {
    return this.readings.organizations ?? [];
  }

  organization(): NavigationOrganization | undefined {
    return this.readings.organization;
  }

  project(): NavigationProject | undefined {
    return this.readings.project;
  }

  team(): NavigationTeam | undefined {
    return this.readings.team;
  }

  openableTeams(): readonly NavigationTeam[] {
    return this.readings.openableTeams ?? this.readings.organization?.teams ?? [];
  }

  isLoading(): boolean {
    return this.readings.isLoading ?? false;
  }

  currentUser(): NavigationUser | undefined {
    if (this.readings.currentUser) return this.readings.currentUser;
    if (this.readings.currentUserId === void 0) return void 0;
    return {
      id: this.readings.currentUserId,
      name: null,
      email: null,
      image: null,
    };
  }

  organizationRole(): string | undefined {
    return this.readings.organizationRole;
  }

  rememberedProjectSlug(): string {
    return this.readings.rememberedProjectSlug ?? "";
  }

  hasPermission(permission: string): boolean {
    return (this.readings.permissions ?? []).includes(permission);
  }

  hasOrganizationPermission(permission: string): boolean {
    return (
      this.hasPermission(permission) ||
      (this.readings.organizationPermissions ?? []).includes(permission)
    );
  }

  featureFlag(flag: ReleaseFlagToken): NavigationFlagReading {
    return this.readings.flags?.[flag.name] ?? { enabled: false, isLoading: false };
  }

  waiting(): ReactNode {
    return this.readings.waiting ?? null;
  }

  notFound(): ReactNode {
    return this.readings.notFound ?? null;
  }

  override teamAccessWaiting(input: { organizationName: string; projectSlug?: string }): ReactNode {
    return this.readings.teamAccessWaiting?.(input) ?? null;
  }

  pathname(): string {
    return this.readings.pathname ?? "/";
  }

  override historyAction(): NavigationHistoryAction {
    return this.readings.historyAction ?? "push";
  }

  search(): string {
    return this.readings.search ?? "";
  }

  projectParam(): string | undefined {
    return this.readings.projectParam;
  }

  projectSlugFromAddress(): string | undefined {
    return "projectSlugFromAddress" in this.readings
      ? this.readings.projectSlugFromAddress
      : this.readings.projectParam;
  }

  catchAllPath(): string {
    return this.readings.catchAllPath ?? "";
  }

  deployment(): NavigationDeployment {
    return { ...SELF_HOSTED_PRODUCTION, ...this.readings.deployment };
  }

  plan(): NavigationPlanReading {
    return { ...FREE_PLAN, ...this.readings.plan };
  }

  opsAccess(): NavigationOpsAccess {
    return { ...NO_OPS_ACCESS, ...this.readings.opsAccess };
  }

  commandBar(): NavigationCommandBar | null {
    return this.readings.commandBar ?? null;
  }

  openDrawer(drawer: string, params?: Record<string, string>): void {
    this.actions.openDrawer?.(drawer, params);
  }

  openDrawerByToken<Props>(drawer: UiDrawerToken<Props>, props?: Partial<Props>): void {
    this.actions.openDrawerByToken?.(drawer, props);
  }

  langy(): NavigationLangy | null {
    return this.readings.langy ?? null;
  }

  override langyDockRoom({ render }: { render: (inset: number) => ReactNode }): ReactNode {
    return render(this.readings.langyDockInset ?? 0);
  }

  supportChat(): NavigationSupportChat | null {
    return this.readings.supportChat ?? null;
  }

  accountMenu(): NavigationAccountMenu | null {
    return this.readings.accountMenu ?? null;
  }

  rememberScope(write: NavigationScopeWrite): void {
    this.actions.rememberScope?.(write);
  }

  signOut(): void {
    this.actions.signOut?.();
  }

  setDocumentTitle(title: string): () => void {
    this.actions.setDocumentTitle?.(title);
    return () => void 0;
  }

  replace(to: string): void {
    this.actions.replace?.(to);
  }

  navigate(to: string): void {
    this.actions.navigate?.(to);
  }

  back(): void {
    this.actions.back?.();
  }
}

/** Mounts children under a stub host. */
export function WithStubNavigationHost({
  children,
  readings,
  actions,
}: {
  children: ReactNode;
  readings?: StubNavigationReadings;
  actions?: StubNavigationActions;
}) {
  return (
    <NavigationHostProvider value={StubNavigationHost.create(readings, actions)}>
      {children}
    </NavigationHostProvider>
  );
}
