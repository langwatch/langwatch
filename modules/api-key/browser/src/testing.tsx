// Test host: abstract class; fake records screen actions (queries, drawers, copies, device flow).
// Device flow is programmable (four lookup outcomes, two approve outcomes). Not exported.

import type { DocsSessionKeyMinted, DocsSessionMessage } from "@langwatch/api-key-contract";
import type { UiDrawerToken, UiTokenIdentity } from "@langwatch/browser-host/declarations";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { nowInstant, type Instant } from "@langwatch/time";
import type { ReactElement, ReactNode } from "react";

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
} from "./model/api-key-host.ts";
import {
  AuthorizeHostApi,
  AuthorizeHostProvider,
  type AuthorizeFailureNotice,
  type AuthorizeSessionStatus,
  type DocsOpener,
  type DocsSessionAvailabilityReading,
  type McpAuthorizeAnswer,
  type McpAuthorizeRequest,
} from "./model/authorize-host.ts";

/** One recorded `openDrawerByToken` call. */
export type RecordedDrawerOpen = { drawer: UiTokenIdentity; props: object | undefined };

/** One recorded clipboard write. */
export type RecordedCopy = { text: string; succeeded: ApiKeySuccessNotice };

export class FakeApiKeyHost extends ApiKeyHostApi {
  readonly queryWrites: Readonly<Record<string, string | undefined>>[] = [];
  readonly drawerOpens: RecordedDrawerOpen[] = [];
  readonly successes: ApiKeySuccessNotice[] = [];
  readonly failures: ApiKeyFailureNotice[] = [];
  readonly copies: RecordedCopy[] = [];
  readonly navigations: { kind: "navigate" | "replace"; to: string }[] = [];
  readonly leadSources: string[] = [];
  readonly lookups: string[] = [];
  readonly approvals: CliDeviceApproval[] = [];
  readonly denials: string[] = [];
  signOuts = 0;
  private nextCopyAnswer?: Promise<boolean>;

  constructor(
    private readonly options: {
      scope?: Partial<ApiKeyHostScope>;
      grants?: ReadonlySet<string>;
      availableScopes?: ApiKeyAvailableScopes;
      organizations?: ApiKeyOrganization[] | undefined;
      currentUser?: ApiKeyActor;
      sessionStatus?: ApiKeySessionStatus;
      apiEndpoint?: string;
      query?: Readonly<Record<string, string | undefined>>;
      fragment?: string;
      copySucceeds?: boolean;
      lookup?: CliDeviceCodeLookup;
      approve?: CliDeviceActionResult;
      deny?: CliDeviceActionResult;
    } = {},
  ) {
    super();
  }

  scope(): ApiKeyHostScope {
    return {
      organizationId: "org-1",
      organizationName: "ACME",
      teamId: "team-1",
      projectId: "proj-1",
      projectName: "Web App",
      projectSlug: "web-app",
      ...this.options.scope,
    };
  }

  hasPermission(permission: string): boolean {
    return (this.options.grants ?? new Set(["project:manage", "organization:view"])).has(
      permission,
    );
  }

  availableScopes(): ApiKeyAvailableScopes {
    return (
      this.options.availableScopes ?? {
        organization: { id: "org-1", name: "ACME" },
        teams: [{ id: "team-1", name: "Platform" }],
        projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
      }
    );
  }

  organizations(): ApiKeyOrganization[] | undefined {
    return this.options.organizations;
  }

  currentUser(): ApiKeyActor {
    return this.options.currentUser ?? { id: "user-1" };
  }

  sessionStatus(): ApiKeySessionStatus {
    return this.options.sessionStatus ?? "authenticated";
  }

  apiEndpoint(): string {
    return this.options.apiEndpoint ?? "https://app.langwatch.ai";
  }

  route(): ApiKeyRouteReading {
    return {
      params: {},
      query: this.options.query ?? {},
      fragment: this.options.fragment ?? "",
    };
  }

  setQuery(next: Readonly<Record<string, string | undefined>>): void {
    this.queryWrites.push(next);
  }

  replace(to: string): void {
    this.navigations.push({ kind: "replace", to });
  }

  navigate(to: string): void {
    this.navigations.push({ kind: "navigate", to });
  }

  succeeded(notice: ApiKeySuccessNotice): void {
    this.successes.push(notice);
  }

  failed(failure: ApiKeyFailureNotice): void {
    this.failures.push(failure);
  }

  /** Makes the next copy wait; the returned function settles it. Copies still record. */
  deferNextCopy(): (ok: boolean) => void {
    let settle!: (ok: boolean) => void;
    this.nextCopyAnswer = new Promise<boolean>((done) => {
      settle = done;
    });
    return settle;
  }

  copyToClipboard(request: { text: string; succeeded: ApiKeySuccessNotice }): Promise<boolean> {
    this.copies.push(request);
    const answer = this.nextCopyAnswer ?? Promise.resolve(this.options.copySucceeds ?? true);
    this.nextCopyAnswer = undefined;
    return answer;
  }

  recordLeadSourceIfAbsent(source: string): void {
    this.leadSources.push(source);
  }

  signOut(): void {
    this.signOuts += 1;
  }

  openDrawerByToken<Props>(drawer: UiDrawerToken<Props>, props?: Partial<Props>): void {
    this.drawerOpens.push({ drawer, props });
  }

  lookupDeviceCode(userCode: string): Promise<CliDeviceCodeLookup> {
    this.lookups.push(userCode);
    return Promise.resolve(
      this.options.lookup ?? {
        outcome: "pending",
        userCode,
        status: "pending",
        expiresAt: nowInstant().epochMilliseconds + 10 * 60_000,
        credentialType: "device_session",
        management: false,
        client: null,
        multiOrganization: false,
        createdAt: nowInstant().epochMilliseconds,
        requesterAddress: "203.0.113.7",
        requesterCountry: "NL",
      },
    );
  }

  approveDeviceCode(approval: CliDeviceApproval): Promise<CliDeviceActionResult> {
    this.approvals.push(approval);
    return Promise.resolve(this.options.approve ?? { outcome: "ok" });
  }

  denyDeviceCode(userCode: string): Promise<CliDeviceActionResult> {
    this.denials.push(userCode);
    return Promise.resolve(this.options.deny ?? { outcome: "ok" });
  }
}

/** Renders a screen inside the Design System's provider and a host. */
export function renderWithApiKeyHost(
  element: ReactElement,
  host: FakeApiKeyHost = new FakeApiKeyHost(),
) {
  return {
    host,
    ...renderWithDesignSystem(<ApiKeyHostProvider value={host}>{element}</ApiKeyHostProvider>),
  };
}

/** Records what the authorize screens asked the shell to do; the answer is scripted. */
export class FakeAuthorizeHost extends AuthorizeHostApi {
  readonly requests: McpAuthorizeRequest[] = [];
  readonly failures: AuthorizeFailureNotice[] = [];
  readonly copies: string[] = [];
  readonly moves: { kind: "navigate" | "replace" | "handOff"; to: string }[] = [];

  constructor(
    private readonly options: {
      status?: AuthorizeSessionStatus;
      projectId?: string;
      query?: Readonly<Record<string, string | undefined>>;
      answer?: McpAuthorizeAnswer | Error;
      token?: string;
      projectSwitcher?: ReactNode;
      copyFails?: boolean;
      docsOrigins?: readonly string[];
      impersonated?: boolean;
      /** Whether the page was opened as a popup by the docs. */
      hasOpener?: boolean;
      docsKey?: DocsSessionKeyMinted | Error;
      /** The organization's docs playground switch; on unless a test says otherwise. */
      docsSessionAvailability?: DocsSessionAvailabilityReading;
    } = {},
  ) {
    super();
  }

  /** Every message posted to the opener, with the origin it was addressed to. */
  readonly posted: { message: DocsSessionMessage; targetOrigin: string }[] = [];
  readonly docsMints: Parameters<AuthorizeHostApi["mintDocsSessionKey"]>[0][] = [];
  closed = 0;

  scope() {
    return { projectId: this.options.projectId, projectName: void 0 };
  }

  docsOrigins(): readonly string[] {
    return this.options.docsOrigins ?? [];
  }

  actingAsAnother(): boolean {
    return this.options.impersonated ?? false;
  }

  appOrigin(): string {
    return "https://app.example.com";
  }

  docsOpener(): DocsOpener | null {
    if (this.options.hasOpener === false) return null;

    return { post: (input) => this.posted.push(input) };
  }

  docsSessionAvailability(): DocsSessionAvailabilityReading {
    return this.options.docsSessionAvailability ?? "enabled";
  }

  mintDocsSessionKey(input: Parameters<AuthorizeHostApi["mintDocsSessionKey"]>[0]) {
    this.docsMints.push(input);
    const answer = this.options.docsKey ?? {
      token: "sk-lw-docs",
      expiresAt: "2026-10-26T12:05:00.000Z",
      expiresIn: 300,
      project: { id: input.projectId, name: "Checkout" },
    };
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }

  closeWindow(): void {
    this.closed += 1;
  }

  sessionStatus(): AuthorizeSessionStatus {
    return this.options.status ?? "authenticated";
  }

  route() {
    return { pathname: "/mcp/authorize", query: this.options.query ?? {} };
  }

  navigate(to: string): void {
    this.moves.push({ kind: "navigate", to });
  }

  replace(to: string): void {
    this.moves.push({ kind: "replace", to });
  }

  handOffTo(url: string): void {
    this.moves.push({ kind: "handOff", to: url });
  }

  /** Each mint's expiry, `undefined` meaning "No expiration". */
  readonly mints: (Instant | undefined)[] = [];

  mintProjectToken({ expiresAt }: { expiresAt: Instant | undefined }): Promise<string | undefined> {
    this.mints.push(expiresAt);
    return Promise.resolve(this.options.token);
  }

  projectSwitcher(): ReactNode {
    return this.options.projectSwitcher ?? null;
  }

  authorizeMcpClient(request: McpAuthorizeRequest): Promise<McpAuthorizeAnswer> {
    this.requests.push(request);
    const answer = this.options.answer ?? { ok: true };
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }

  succeeded(): void {}

  failed(failure: AuthorizeFailureNotice): void {
    this.failures.push(failure);
  }

  copyToClipboard(input: { text: string }): Promise<boolean> {
    this.copies.push(input.text);
    return Promise.resolve(!this.options.copyFails);
  }
}

/** Renders an authorize screen inside the Design System's provider and a host. */
export function renderWithAuthorizeHost(element: ReactElement, host: FakeAuthorizeHost) {
  return renderWithDesignSystem(
    <AuthorizeHostProvider value={host}>{element}</AuthorizeHostProvider>,
  );
}
