// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Single sign-on, as both of its callers reach it: the licence gate a sign-in
 * page asks which provider to offer, and the operator's connection ledger.
 *
 * Every read and every command on the ledger is gated on the platform-operator
 * grant at the platform tier, never an org-scoped permission, because who may
 * attest a customer's domain must not widen with an org role — and recorded
 * AFTER the ledger answers, so the row says what happened rather than what was
 * attempted: a refusal and a failure both leave no row behind.
 */
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import {
  ssoConfig,
  SsoApi,
  type SsoApi as SsoApiContract,
  type SignInProviderMounts,
  type ActivateSsoConnectionInput,
  type AdminSsoConnection,
  type AdminSsoConnectionPage,
  type ListSsoConnectionsInput,
  type OperatorSsoMigrationProgressInput,
  type RegisterSsoConnectionInput,
  type AttestSsoDomainInput,
  type RejectSsoDomainClaimInput,
  type SsoBreakGlassBinding,
  type SsoBreakGlassBindingInput,
  type SsoBreakGlassCandidate,
  type SsoBreakGlassGrant,
  type SsoBreakGlassGrantInput,
  type SsoBreakGlassRenewal,
  type SsoBreakGlassRenewalInput,
  type SsoConfig,
  type SsoConfiguration,
  type SsoConnectionByIdInput,
  type SsoConnectionHistoryEntry,
  type SsoConnectionReasonInput,
  type SsoAdministrator,
  type SsoConnectionTarget,
  type SsoDomainClaimOutcome,
  type SsoDomainProof,
  type SsoDomainProved,
  type SsoDomainTarget,
  type SsoHistoryActivity,
  type SsoOperator,
  type SsoSetupArrivalsInput,
  type SsoSetupConnectionInput,
  type SsoSetupDomainInput,
  type SsoSetupMigration,
  type SsoSetupMigrationProgressInput,
  type SsoSetupMigrationRouteInput,
  type SsoSetupOrganizationInput,
  type SsoSetupPageView,
  type SsoSetupRegistered,
  type SsoSetupRegisterInput,
  type SsoSetupRemovalInput,
  type SsoSetupIdentityProviderUpdate,
  type SsoSetupIdentityProviderView,
  type SsoSetupRegistration,
  type SsoSetupRenameInput,
  type SsoSetupUpdateIdentityProviderInput,
  type SsoSelfServeAvailability,
  type SsoSelfServeContext,
  type SsoSetupStartMigrationInput,
} from "@langwatch/enterprise-sso-contract";
import {
  configuredAuthProvider,
  isNamedProviderMounted,
  resolveSignInProviders,
} from "@langwatch/enterprise-sso-contract/sign-in-providers";
import type { EventingCommands } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { IdentityApi, SsoConnectionNotFoundError } from "@langwatch/identity-contract";
import { createLogger } from "@langwatch/observability";
import { AdminSurfaceHiddenError } from "@langwatch/ops-contract";
import type { FeatureSetup } from "@langwatch/process";
import { signInProviderSecrets } from "@langwatch/secrets";

import type { SsoSignInProviderPipeline } from "../eventing/sso-sign-in-provider.pipeline.ts";
import {
  buildGenericOAuthConfigs,
  buildSocialGenericOAuthConfigs,
  buildSocialProviders,
} from "../rules/sign-in-providers.rules.ts";
import {
  findDeploymentSignIns,
  ssoServiceProviderAddresses,
} from "../rules/sso-service-provider.rules.ts";
import {
  SsoGateService,
  SsoProviderMountInspector,
  type SsoGateLogger,
} from "../services/sso-gate.service.ts";
import {
  SsoHistoryActivityService,
  type SsoActivityLogger,
  type SsoConnectionHistoryReads,
} from "../services/sso-history-activity.service.ts";
import {
  InstanceLicenseProof,
  LicenseDomainClaimAuthority,
  SsoSelfServeContextService,
} from "../services/sso-self-serve-context.service.ts";
import { SsoSignInProviderFactsService } from "../services/sso-sign-in-provider-facts.service.ts";

/** The operator a command is appended under. The ledger mints nothing itself. */
export type SsoConnectionLedgerOperator = Readonly<{ userId: string }>;

type Commanded<Input> = Input & Readonly<{ operator: SsoConnectionLedgerOperator }>;

/** How long a removal stays reversible before the process manager completes it. */
export type SsoConnectionTeardownRequest = Commanded<SsoConnectionReasonInput> &
  Readonly<{ graceMs: number }>;

export interface SsoConnectionLedger {
  list(input: ListSsoConnectionsInput): Promise<AdminSsoConnectionPage>;
  /** `null` when no connection carries that id; absence is a normal answer here. */
  findById(input: SsoConnectionByIdInput): Promise<AdminSsoConnection | null>;
  registerConnection(input: Commanded<RegisterSsoConnectionInput>): Promise<unknown>;
  claimDomain(input: Commanded<SsoDomainTarget>): Promise<void>;
  approveDomainClaim(input: Commanded<SsoDomainTarget>): Promise<void>;
  rejectDomainClaim(input: Commanded<RejectSsoDomainClaimInput>): Promise<void>;
  attestDomain(input: Commanded<AttestSsoDomainInput>): Promise<void>;
  activateConnection(input: Commanded<ActivateSsoConnectionInput>): Promise<void>;
  suspendConnection(input: Commanded<SsoConnectionReasonInput>): Promise<void>;
  resumeConnection(input: Commanded<SsoConnectionTarget>): Promise<void>;
  requestTeardown(input: SsoConnectionTeardownRequest): Promise<void>;
}

/** The administrator the ceremony's facts name. Minted from the session by
 *  the transport, never taken from an input. */
type SsoSelfServeActor = Readonly<{ userId: string }>;

/** A claim or an ask to prove, with how this organization proves a domain. */
type SsoProvingDomainInput = SsoSetupDomainInput &
  Readonly<{ proof: Extract<SsoSelfServeAvailability, { available: true }>["proof"] }>;

/**
 * The organization's own half of the domain ceremony (ADR-123), as identity
 * offers it. Separate from the back office's ledger above because the two
 * surfaces are gated apart and only share the aggregate underneath.
 */
interface SsoDomainCeremonyLedger {
  claimDomain(
    input: SsoProvingDomainInput,
    actor: SsoSelfServeActor,
  ): Promise<SsoDomainClaimOutcome>;
  proveDomain(input: SsoProvingDomainInput, actor: SsoSelfServeActor): Promise<SsoDomainProof>;
  removeDomain(input: SsoSetupDomainInput, actor: SsoSelfServeActor): Promise<void>;
  checkDomainRecord(input: SsoSetupDomainInput, actor: SsoSelfServeActor): Promise<SsoDomainProved>;
  checkDomainFile(input: SsoSetupDomainInput, actor: SsoSelfServeActor): Promise<SsoDomainProved>;
}

/**
 * The rest of the organization's own journey, as identity offers it: the
 * ceremony above is its domain half, and these are the presses either side of
 * it. Stated as this module's own demand, so a signature identity changes
 * stops this from compiling rather than reaching a screen half-wired.
 */
interface SsoSetupCommandLedger {
  register(
    input: {
      organizationId: string;
      /** What the administrator calls this provider. */
      providerId: string;
      registration: SsoSetupRegistration;
    },
    actor: SsoSelfServeActor,
  ): Promise<{ connectionId: string }>;
  /** The replacement for a grandfathered connection, registered with the same
   *  evidence and carrying over the domains that one already proved. */
  startLegacyMigration(
    input: {
      organizationId: string;
      legacyConnectionId: string;
      providerId: string;
      registration: SsoSetupRegistration;
    },
    actor: SsoSelfServeActor,
  ): Promise<{ connectionId: string }>;
  /** Which half of the pair decides ordinary sign-ins. */
  selectMigrationRoute(
    input: SsoSetupConnectionInput & { route: SsoSetupMigrationRouteInput["route"] },
    actor: SsoSelfServeActor,
  ): Promise<void>;
  /** The cutover's end, re-read and resumable where identity states it. */
  finalizeLegacyMigration(input: SsoSetupConnectionInput, actor: SsoSelfServeActor): Promise<void>;
  rename(
    input: SsoSetupConnectionInput & { name: string },
    actor: SsoSelfServeActor,
  ): Promise<void>;
  /** A grandfathered connection answers `grandfathered`: it has no settings of its own. */
  getIdentityProvider(
    input: SsoSetupConnectionInput,
  ): Promise<SsoSetupIdentityProviderView | { protocol: "grandfathered" }>;
  updateIdentityProvider(
    input: SsoSetupConnectionInput & { idp: SsoSetupIdentityProviderUpdate },
    actor: SsoSelfServeActor,
  ): Promise<void>;
  setArrivals(
    input: SsoSetupConnectionInput & { arrivalPolicy: SsoSetupArrivalsInput["policy"] },
    actor: SsoSelfServeActor,
  ): Promise<void>;
  /** Going live reads its own evidence: what the connection recorded decides,
   *  never an account the caller names. */
  activate(input: SsoSetupConnectionInput, actor: SsoSelfServeActor): Promise<void>;
  discardConnection(input: SsoSetupConnectionInput, actor: SsoSelfServeActor): Promise<void>;
  /** Which removal it was is read from where the connection stands, never
   *  chosen by the caller. */
  removeConnection(
    input: SsoSetupRemovalInput & { graceMs: number },
    actor: SsoSelfServeActor,
  ): Promise<{ removal: "discarded" | "teardown-requested" }>;
}

/**
 * The way back in (D05, ADR-117 §5), as identity offers it. Two reads and
 * three presses, kept apart from the journey above because none of them is
 * plan-gated: a lapsed subscription must never close an organization's own
 * recovery path.
 */
interface SsoBreakGlassLedger {
  findGrants(input: SsoSetupOrganizationInput): Promise<SsoBreakGlassGrant[]>;
  findCandidates(input: SsoSetupOrganizationInput): Promise<SsoBreakGlassCandidate[]>;
  /** The grantor is the actor, never an argument — one is never self-served. */
  grant(
    input: { organizationId: string; userId: string; expiresAtMs: number },
    actor: SsoSelfServeActor,
  ): Promise<SsoBreakGlassBinding>;
  /** Writes a NEW grant naming the old, so the date the previous one ended
   *  stays readable. */
  renew(
    input: { organizationId: string; bindingId: string; expiresAtMs: number },
    actor: SsoSelfServeActor,
  ): Promise<SsoBreakGlassRenewal>;
  /** Ends one now. Refused while it is a live connection's only way back in. */
  revoke(input: SsoBreakGlassBindingInput): Promise<SsoBreakGlassBinding>;
}

/**
 * Identity's own folding of where the setup stands — everything the page
 * reads except the addresses this module serves, which is the half it adds.
 * Demanded as exactly that half, so a field identity stops answering stops
 * this from compiling rather than reaching a screen as undefined.
 */
type SsoSetupJourney = Omit<SsoSetupPageView, "serviceProvider" | "availability">;

interface SsoSetupReads {
  getSetup(input: SsoSetupOrganizationInput): Promise<SsoSetupJourney>;
  /** One cutover's members, paged. The migration is null where the
   *  organization is running none, or where the connection named is not the
   *  replacement in one. */
  getMigrationProgress(
    input: SsoSetupMigrationProgressInput,
  ): Promise<{ migration: SsoSetupMigration | null }>;
}

/** Whether the NAMED provider mounts on Better Auth (main's `authProviderIsMounted`). */
class BetterAuthSsoProviderMount extends SsoProviderMountInspector {
  static create(): BetterAuthSsoProviderMount {
    return new BetterAuthSsoProviderMount();
  }

  isMounted(configuration: SsoConfiguration): boolean {
    return isNamedProviderMounted(configuration);
  }
}

type SsoSetup = FeatureSetup<typeof SsoModule.dependencies, SsoConfig>;

/** Every credential this module resolves, alongside the deployment facts. */
async function resolveConfiguration(
  config: SsoConfig,
  logger: SsoGateLogger,
  secrets: SsoSetup["secrets"],
): Promise<SsoConfiguration> {
  const { deprecatedNameUsed } = configuredAuthProvider(config);
  if (deprecatedNameUsed) {
    logger.warn(
      { module: "sso" },
      "NEXTAUTH_PROVIDER is deprecated - set AUTH_PROVIDER instead. The configured value still applies.",
    );
  }

  return {
    ...(await resolveSignInProviders({
      config,
      into: secrets.into,
      baseUrl: config.publicBaseUrl ?? "http://localhost",
    })),
    isSaas: config.isSaas,
  };
}

/**
 * How long a removal stays reversible before the process manager completes it.
 * Seven days: long enough that a mistaken teardown is noticed by somebody
 * signing in on a Monday, short enough that a connection nobody wants does not
 * linger routing.
 */
const TEARDOWN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether the user holds the platform-operator grant. */
function isPlatformOperator({
  authorization,
  userId,
}: {
  authorization: Pick<AuthzApi, "can">;
  userId: string;
}): Promise<boolean> {
  return authorization.can({
    principal: { type: "user", id: userId },
    permission: "ops:manage",
    scope: { type: "platform" },
  });
}

/** The audit row's target, so a connection's history is one query. */
const AUDIT_TARGET_KIND = "ssoConnection";

export class SsoModule implements SsoApiContract {
  static readonly contract = SsoApi;
  static readonly dependencies = {
    licensing: LicensingApi,
    authorization: AuthzApi,
    auditLog: AuditLogApi,
    identity: IdentityApi,
    featureFlags: FeatureFlagApi,
  };
  static readonly config = ssoConfig;
  static readonly secrets = signInProviderSecrets;

  readonly #gate: SsoGateService;
  readonly #connections: SsoConnectionLedger;
  readonly #ceremony: SsoDomainCeremonyLedger;
  readonly #selfServe: SsoSetupCommandLedger;
  readonly #breakGlass: SsoBreakGlassLedger;
  readonly #history: SsoConnectionHistoryReads;
  readonly #setup: SsoSetupReads;
  /** The deployment an identity provider is pointed back at. */
  readonly #baseUrl: string;
  /** The providers this deployment configured, with their resolved credentials. */
  readonly #configuration: SsoConfiguration;
  readonly #historyActivity: SsoHistoryActivityService;
  readonly #selfServeContext: SsoSelfServeContextService;
  readonly #authorization: AuthzApi;
  readonly #auditLog: AuditLogApi;
  /** Asked per sign-in, never while the process constructs. */
  readonly #identity: IdentityApi;
  readonly #signInProviderFacts: SsoSignInProviderFactsService;

  private constructor({
    gate,
    connections,
    ceremony,
    selfServe,
    breakGlass,
    history,
    setup,
    configuration,
    logger,
    dependencies,
    signInProviderFacts,
  }: {
    gate: SsoGateService;
    connections: SsoConnectionLedger;
    ceremony: SsoDomainCeremonyLedger;
    selfServe: SsoSetupCommandLedger;
    breakGlass: SsoBreakGlassLedger;
    history: SsoConnectionHistoryReads;
    setup: SsoSetupReads;
    configuration: SsoConfiguration;
    logger: SsoActivityLogger;
    dependencies: SsoSetup["dependencies"];
    signInProviderFacts: SsoSignInProviderFactsService;
  }) {
    this.#gate = gate;
    this.#signInProviderFacts = signInProviderFacts;
    this.#connections = connections;
    this.#ceremony = ceremony;
    this.#selfServe = selfServe;
    this.#breakGlass = breakGlass;
    this.#history = history;
    this.#setup = setup;
    this.#baseUrl = configuration.baseUrl;
    this.#configuration = configuration;
    this.#historyActivity = SsoHistoryActivityService.create({ history, logger });
    const isHosted = () => configuration.isSaas;
    this.#selfServeContext = SsoSelfServeContextService.create({
      authority: LicenseDomainClaimAuthority.create({
        isHosted,
        licenseGate: () => gate.platformAllowed(),
        licensing: dependencies.licensing,
      }),
      // The same platform-operator grant the back office gates on.
      platformOperators: {
        isPlatformOperator: ({ actorId }) =>
          isPlatformOperator({ authorization: dependencies.authorization, userId: actorId }),
      },
      licenseProof: InstanceLicenseProof.create({ licensing: dependencies.licensing }),
      // Hosted self-serve (tier 3) is opted into per organization (D05).
      optIn: {
        isOptedIn: ({ organizationId }) =>
          dependencies.featureFlags.isEnabled("self_serve_sso", {
            kind: "organization",
            organizationId,
          }),
      },
      isHosted,
    });
    this.#authorization = dependencies.authorization;
    this.#auditLog = dependencies.auditLog;
    this.#identity = dependencies.identity;
  }

  static async create({ dependencies, config, secrets }: SsoSetup): Promise<SsoModule> {
    const logger = createLogger("langwatch:sso");
    // A peer may not be invoked while the process constructs, so the ledger
    // forwards to identity per call rather than being fetched here.
    const admin = () => dependencies.identity.ssoAdmin();
    const connections: SsoConnectionLedger = {
      list: (input) => admin().list(input),
      findById: (input) => admin().findById(input),
      registerConnection: (input) => admin().registerConnection(input),
      claimDomain: (input) => admin().claimDomain(input),
      approveDomainClaim: (input) => admin().approveDomainClaim(input),
      rejectDomainClaim: (input) => admin().rejectDomainClaim(input),
      attestDomain: (input) => admin().attestDomain(input),
      activateConnection: (input) => admin().activateConnection(input),
      suspendConnection: (input) => admin().suspendConnection(input),
      resumeConnection: (input) => admin().resumeConnection(input),
      requestTeardown: (input) => admin().requestTeardown(input),
    };
    const ceremony = () => dependencies.identity.ssoDomainCeremony();
    const domains: SsoDomainCeremonyLedger = {
      claimDomain: (input, actor) => ceremony().claimDomain({ ...input, actor }),
      proveDomain: (input, actor) => ceremony().proveDomain({ ...input, actor }),
      removeDomain: (input, actor) => ceremony().removeDomain({ ...input, actor }),
      checkDomainRecord: (input, actor) => ceremony().checkDomainRecord({ ...input, actor }),
      checkDomainFile: (input, actor) => ceremony().checkDomainFile({ ...input, actor }),
    };
    const setup = () => dependencies.identity.ssoSetupCommands();
    const selfServe: SsoSetupCommandLedger = {
      register: (input, actor) => setup().register({ ...input, actor }),
      startLegacyMigration: (input, actor) => setup().startLegacyMigration({ ...input, actor }),
      selectMigrationRoute: (input, actor) => setup().selectMigrationRoute({ ...input, actor }),
      finalizeLegacyMigration: (input, actor) =>
        setup().finalizeLegacyMigration({ ...input, actor }),
      rename: (input, actor) => setup().rename({ ...input, actor }),
      getIdentityProvider: (input) => setup().getIdentityProvider(input),
      updateIdentityProvider: (input, actor) => setup().updateIdentityProvider({ ...input, actor }),
      setArrivals: (input, actor) => setup().setArrivals({ ...input, actor }),
      activate: (input, actor) => setup().activate({ ...input, actor }),
      discardConnection: (input, actor) => setup().discardConnection({ ...input, actor }),
      removeConnection: (input, actor) => setup().removeConnection({ ...input, actor }),
    };
    const ways = () => dependencies.identity.ssoBreakGlass();
    const breakGlass: SsoBreakGlassLedger = {
      findGrants: (input) => ways().findGrants(input),
      findCandidates: (input) => ways().findCandidates(input),
      grant: (input, actor) => ways().grant({ ...input, actor }),
      renew: (input, actor) => ways().renew({ ...input, actor }),
      revoke: (input) => ways().revoke(input),
    };
    const configuration = await resolveConfiguration(config, logger, secrets);
    return new SsoModule({
      gate: SsoGateService.create({
        configuration,
        licensing: dependencies.licensing,
        logger,
        providerMountInspector: BetterAuthSsoProviderMount.create(),
      }),
      connections,
      ceremony: domains,
      selfServe,
      breakGlass,
      history: {
        getHistory: (input) => dependencies.identity.ssoConnectionHistory().getHistory(input),
      },
      setup: {
        getSetup: (input) => dependencies.identity.ssoSetup().getSetup(input),
        getMigrationProgress: (input) =>
          dependencies.identity.ssoSetup().getMigrationProgress(input),
      },
      configuration,
      logger,
      dependencies,
      signInProviderFacts: SsoSignInProviderFactsService.create({ logger }),
    });
  }

  /** Binds the sso_sign_in_provider pipeline's sender. */
  connectSignInProviderCommands(commands: EventingCommands<SsoSignInProviderPipeline>): void {
    this.#signInProviderFacts.connect(commands);
  }

  /**
   * Where this organization's setup stands. Identity folds the journey; the
   * addresses an identity provider is pointed at are this module's, because
   * this module is what answers them.
   */
  async getSetup(
    input: SsoSetupOrganizationInput,
    by: SsoAdministrator,
  ): Promise<SsoSetupPageView> {
    const journey = await this.#setup.getSetup(input);

    return {
      ...journey,
      availability: await this.#selfServeContext.availability({ ...input, actorId: by.id }),
      serviceProvider: {
        ...ssoServiceProviderAddresses({
          baseUrl: this.#baseUrl,
          connectionId: journey.connection?.connectionId ?? null,
        }),
        deploymentSignIn:
          findDeploymentSignIns({
            provider: await this.resolveProvider(),
            baseUrl: this.#baseUrl,
          })[0] ?? null,
      },
    };
  }

  /** Which tier this organization's own setup runs under (D05). */
  getSelfServeContext(input: SsoSetupOrganizationInput): Promise<SsoSelfServeContext> {
    return this.#selfServeContext.resolve(input);
  }

  /** One cutover's members, paged. The setup read carries the first page. */
  getMigrationProgress(
    input: SsoSetupMigrationProgressInput,
  ): Promise<{ migration: SsoSetupMigration | null }> {
    return this.#setup.getMigrationProgress(input);
  }

  async findConnectionHistory(
    input: SsoSetupConnectionInput,
  ): Promise<SsoConnectionHistoryEntry[]> {
    const entries = await this.#history.getHistory(input);

    return entries.map((entry) => ({
      eventId: entry.eventId,
      eventType: entry.eventType,
      occurredAtMs: entry.occurredAtMs,
      summary: entry.summary,
      carriedOver: entry.carriedOver,
    }));
  }

  watchConnectionHistory(
    input: SsoSetupConnectionInput & { signal?: AbortSignal },
  ): AsyncGenerator<SsoHistoryActivity> {
    return this.#historyActivity.ticks(input);
  }

  platformAllowed(): Promise<boolean> {
    return this.#gate.platformAllowed();
  }

  providerIsMounted(): boolean {
    return this.#gate.providerIsMounted();
  }

  resolveProvider(): Promise<string> {
    return this.#gate.resolveProvider();
  }

  async getSignInProviderMounts(input: {
    baseUrl: string;
    onMicrosoftProfile?: (profile: Record<string, unknown>) => Promise<void>;
  }): Promise<SignInProviderMounts> {
    const mounts: SignInProviderMounts = {
      socialProviders: buildSocialProviders(
        { ...this.#configuration, baseUrl: input.baseUrl },
        input.onMicrosoftProfile ? { onMicrosoftProfile: input.onMicrosoftProfile } : {},
      ),
      genericOAuthConfigs: [
        ...(buildGenericOAuthConfigs(
          { ...this.#configuration, baseUrl: input.baseUrl },
          {
            isBrokeredAddressProved: (args) =>
              this.#identity.ssoAssertion().isBrokeredAddressProved(args),
          },
        ) ?? []),
        ...buildSocialGenericOAuthConfigs({ ...this.#configuration, baseUrl: input.baseUrl }),
      ],
    };
    await this.#signInProviderFacts.signInProviderMounted({
      provider: this.#configuration.provider,
      mounted: this.#gate.providerIsMounted(),
    });
    return mounts;
  }

  async listConnections(
    input: ListSsoConnectionsInput,
    by: SsoOperator,
  ): Promise<AdminSsoConnectionPage> {
    return this.#audited({
      by,
      action: "getAll",
      args: { page: input.page, pageSize: input.pageSize, hasSearch: Boolean(input.search) },
      command: () => this.#connections.list(input),
    });
  }

  async findConnection(
    input: SsoConnectionByIdInput,
    by: SsoOperator,
  ): Promise<AdminSsoConnection | undefined> {
    return this.#audited({
      by,
      action: "getById",
      args: { connectionId: input.connectionId },
      command: async () => (await this.#connections.findById(input)) ?? undefined,
    });
  }

  async registerConnection(input: RegisterSsoConnectionInput, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "register",
      args: { ...input },
      command: (operator) => this.#connections.registerConnection({ ...input, operator }),
    });
  }

  async claimDomain(input: SsoDomainTarget, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "claimDomain",
      args: { ...input },
      command: (operator) => this.#connections.claimDomain({ ...input, operator }),
    });
  }

  async approveDomainClaim(input: SsoDomainTarget, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "approveDomainClaim",
      args: { ...input },
      command: (operator) => this.#connections.approveDomainClaim({ ...input, operator }),
    });
  }

  async rejectDomainClaim(input: RejectSsoDomainClaimInput, by: SsoOperator): Promise<void> {
    // The note is an operator's prose about a customer and audit rows outlive
    // the decision, so the command carries it and the audit row does not.
    const { note: _note, ...recorded } = input;
    await this.#audited({
      by,
      action: "rejectDomainClaim",
      args: recorded,
      command: (operator) => this.#connections.rejectDomainClaim({ ...input, operator }),
    });
  }

  async attestDomain(input: AttestSsoDomainInput, by: SsoOperator): Promise<void> {
    const { note: _note, ...recorded } = input;
    await this.#audited({
      by,
      action: "attestDomain",
      args: recorded,
      command: (operator) => this.#connections.attestDomain({ ...input, operator }),
    });
  }

  async activateConnection(input: ActivateSsoConnectionInput, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "activate",
      args: { ...input },
      command: (operator) => this.#connections.activateConnection({ ...input, operator }),
    });
  }

  async suspendConnection(input: SsoConnectionReasonInput, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "suspend",
      args: { ...input },
      command: (operator) => this.#connections.suspendConnection({ ...input, operator }),
    });
  }

  async resumeConnection(input: SsoConnectionTarget, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "resume",
      args: { ...input },
      command: (operator) => this.#connections.resumeConnection({ ...input, operator }),
    });
  }

  async requestTeardown(input: SsoConnectionReasonInput, by: SsoOperator): Promise<void> {
    await this.#audited({
      by,
      action: "requestTeardown",
      args: { ...input },
      command: (operator) =>
        this.#connections.requestTeardown({ ...input, operator, graceMs: TEARDOWN_GRACE_MS }),
    });
  }

  async findConnectionHistoryForOperator(
    input: SsoConnectionByIdInput,
    by: SsoOperator,
  ): Promise<SsoConnectionHistoryEntry[] | undefined> {
    return this.#audited({
      by,
      action: "getHistory",
      args: { connectionId: input.connectionId },
      command: async () => {
        const connection = await this.#connections.findById(input);
        if (!connection) return undefined;
        return this.findConnectionHistory({
          organizationId: connection.organizationId,
          connectionId: connection.connectionId,
        });
      },
    });
  }

  async getMigrationProgressForOperator(
    input: OperatorSsoMigrationProgressInput,
    by: SsoOperator,
  ): Promise<{ migration: SsoSetupMigration | null }> {
    return this.#audited({
      by,
      action: "getMigrationProgress",
      args: { connectionId: input.connectionId },
      command: async () => {
        const connection = await this.#connections.findById({ connectionId: input.connectionId });
        if (!connection) return { migration: null };
        return this.#setup.getMigrationProgress({
          organizationId: connection.organizationId,
          connectionId: connection.connectionId,
          cursor: input.cursor,
          limit: input.limit,
        });
      },
    });
  }

  /** Not plan-gated: the operator acts for the organization, as main's back office did. */
  async startLegacyMigrationForOperator(
    input: SsoSetupStartMigrationInput,
    by: SsoOperator,
  ): Promise<SsoSetupRegistered> {
    return this.#audited({
      by,
      action: "startLegacyMigration",
      args: {
        organizationId: input.organizationId,
        connectionId: input.legacyConnectionId,
        providerId: input.providerId,
        protocol: input.idp.protocol,
      },
      command: async (operator) => {
        const connection = await this.#connections.findById({
          connectionId: input.legacyConnectionId,
        });
        if (connection?.organizationId !== input.organizationId) {
          throw new SsoConnectionNotFoundError(
            `connection ${input.legacyConnectionId} is not in organization ${input.organizationId}`,
          );
        }
        return this.#selfServe.startLegacyMigration(
          {
            organizationId: connection.organizationId,
            legacyConnectionId: connection.connectionId,
            providerId: input.providerId,
            registration: input.idp,
          },
          operator,
        );
      },
    });
  }

  async setupClaimDomain(
    input: SsoSetupDomainInput,
    by: SsoAdministrator,
  ): Promise<SsoDomainClaimOutcome> {
    const { proof } = await this.#assertSelfServeAvailable(input.organizationId, by);

    return this.#attempted({
      by,
      action: "claimDomain",
      args: input,
      ceremony: (actor) => this.#ceremony.claimDomain({ ...input, proof }, actor),
    });
  }

  async setupProveDomain(
    input: SsoSetupDomainInput,
    by: SsoAdministrator,
  ): Promise<SsoDomainProof> {
    const { proof } = await this.#assertSelfServeAvailable(input.organizationId, by);

    return this.#attempted({
      by,
      action: "proveDomain",
      args: input,
      ceremony: (actor) => this.#ceremony.proveDomain({ ...input, proof }, actor),
    });
  }

  setupRemoveDomain(input: SsoSetupDomainInput, by: SsoAdministrator): Promise<void> {
    return this.#attempted({
      by,
      action: "removeDomain",
      args: input,
      ceremony: (actor) => this.#ceremony.removeDomain(input, actor),
    });
  }

  async setupCheckDomainRecord(
    input: SsoSetupDomainInput,
    by: SsoAdministrator,
  ): Promise<SsoDomainProved> {
    await this.#assertSelfServeAvailable(input.organizationId);

    return this.#attempted({
      by,
      action: "checkDomainRecord",
      args: input,
      ceremony: (actor) => this.#ceremony.checkDomainRecord(input, actor),
    });
  }

  async setupCheckDomainFile(
    input: SsoSetupDomainInput,
    by: SsoAdministrator,
  ): Promise<SsoDomainProved> {
    await this.#assertSelfServeAvailable(input.organizationId);

    return this.#attempted({
      by,
      action: "checkDomainFile",
      args: input,
      ceremony: (actor) => this.#ceremony.checkDomainFile(input, actor),
    });
  }

  /**
   * Registering is the purchase, so the plan gate is declared on its door.
   * The audit row records who asked for what and NOT this input: it carries
   * a client secret, so the recorded args name the protocol instead.
   */
  async setupRegister(
    input: SsoSetupRegisterInput,
    by: SsoAdministrator,
  ): Promise<SsoSetupRegistered> {
    await this.#assertSelfServeAvailable(input.organizationId);

    return this.#attempted({
      by,
      action: "register",
      args: {
        organizationId: input.organizationId,
        providerId: input.providerId,
        protocol: input.idp.protocol,
      },
      ceremony: (actor) =>
        this.#selfServe.register(
          {
            organizationId: input.organizationId,
            providerId: input.providerId,
            registration: input.idp,
          },
          actor,
        ),
    });
  }

  /** Registering a replacement is registering, so its door declares the same plan gate. */
  async setupStartLegacyMigration(
    input: SsoSetupStartMigrationInput,
    by: SsoAdministrator,
  ): Promise<SsoSetupRegistered> {
    await this.#assertSelfServeAvailable(input.organizationId);

    return this.#attempted({
      by,
      action: "startLegacyMigration",
      args: {
        organizationId: input.organizationId,
        connectionId: input.legacyConnectionId,
        providerId: input.providerId,
        protocol: input.idp.protocol,
      },
      ceremony: (actor) =>
        this.#selfServe.startLegacyMigration(
          {
            organizationId: input.organizationId,
            legacyConnectionId: input.legacyConnectionId,
            providerId: input.providerId,
            registration: input.idp,
          },
          actor,
        ),
    });
  }

  /**
   * One recovery lever with two directions. Moving ordinary traffic to the
   * replacement is part of the paid rollout; moving it back to the
   * grandfathered provider is always reachable, a lapsed plan included.
   */
  async setupSelectMigrationRoute(
    input: SsoSetupMigrationRouteInput,
    by: SsoAdministrator,
  ): Promise<void> {
    await this.#attempted({
      by,
      action: "selectMigrationRoute",
      args: { ...input },
      ceremony: (actor) => this.#selfServe.selectMigrationRoute(input, actor),
    });
  }

  /**
   * Finishing the cutover is part of the rollout that was bought, so its door
   * gates it like the registration that started it. What finalizing takes
   * with it — and whether the evidence still allows it — is identity's,
   * re-read there at the moment of the press.
   */
  async setupFinalizeLegacyMigration(
    input: SsoSetupConnectionInput,
    by: SsoAdministrator,
  ): Promise<void> {
    await this.#assertSelfServeAvailable(input.organizationId);

    await this.#attempted({
      by,
      action: "finalizeLegacyMigration",
      args: { ...input },
      ceremony: (actor) => this.#selfServe.finalizeLegacyMigration(input, actor),
    });
  }

  /**
   * Ungated: a rename decides nothing about who signs in, and an organization
   * whose plan lapsed still reads these cards. The name is audited in full —
   * it is the word the card shows, and who changed it is what the history
   * beside it is for.
   */
  async setupRename(input: SsoSetupRenameInput, by: SsoAdministrator): Promise<void> {
    await this.#attempted({
      by,
      action: "rename",
      args: { ...input },
      ceremony: (actor) => this.#selfServe.rename(input, actor),
    });
  }

  async findIdentityProvider(
    input: SsoSetupConnectionInput,
  ): Promise<SsoSetupIdentityProviderView | null> {
    const view = await this.#selfServe.getIdentityProvider(input);
    return view.protocol === "grandfathered" ? null : view;
  }

  /**
   * Gated like registering, because these settings decide where sign-ins go.
   * The audit row names the protocol and leaves the settings out: they can
   * carry a client secret.
   */
  async setupUpdateIdentityProvider(
    input: SsoSetupUpdateIdentityProviderInput,
    by: SsoAdministrator,
  ): Promise<void> {
    await this.#assertSelfServeAvailable(input.organizationId);

    await this.#attempted({
      by,
      action: "updateIdentityProvider",
      args: {
        organizationId: input.organizationId,
        connectionId: input.connectionId,
        protocol: input.idp.protocol,
      },
      ceremony: (actor) => this.#selfServe.updateIdentityProvider(input, actor),
    });
  }

  /**
   * Which answer an organization is on is the whole fact somebody asking why a
   * stranger turned up in the member list needs, so the row carries it.
   */
  async setupSetArrivals(input: SsoSetupArrivalsInput, by: SsoAdministrator): Promise<void> {
    await this.#assertSelfServeAvailable(input.organizationId);

    await this.#attempted({
      by,
      action: "setArrivals",
      args: { ...input },
      ceremony: (actor) =>
        this.#selfServe.setArrivals(
          {
            organizationId: input.organizationId,
            connectionId: input.connectionId,
            arrivalPolicy: input.policy,
          },
          actor,
        ),
    });
  }

  /**
   * Turning it on is the same purchase registering was, so it is gated the
   * same way. The preconditions are the aggregate's and are refused one at a
   * time, so the page can name the one step still outstanding.
   */
  async setupActivate(input: SsoSetupConnectionInput, by: SsoAdministrator): Promise<void> {
    await this.#assertSelfServeAvailable(input.organizationId);

    await this.#attempted({
      by,
      action: "activate",
      args: { ...input },
      ceremony: (actor) => this.#selfServe.activate(input, actor),
    });
  }

  /** Ungated, like the removal below it: a lapsed plan must never be the
   *  reason an organization cannot take its own connection back out. */
  async setupDiscardConnection(
    input: SsoSetupConnectionInput,
    by: SsoAdministrator,
  ): Promise<void> {
    await this.#attempted({
      by,
      action: "discardConnection",
      args: { ...input },
      ceremony: (actor) => this.#selfServe.discardConnection(input, actor),
    });
  }

  async setupRemoveConnection(input: SsoSetupRemovalInput, by: SsoAdministrator): Promise<void> {
    await this.#attempted({
      by,
      action: "removeConnection",
      args: { ...input },
      ceremony: (actor) =>
        this.#selfServe.removeConnection({ ...input, graceMs: TEARDOWN_GRACE_MS }, actor),
    });
  }

  /**
   * The ways back in this organization holds. A read, and never plan-gated:
   * the whole point of the grant is the morning the identity provider is
   * broken, which is no moment to discover the plan lapsed too.
   */
  findBreakGlassGrants(input: SsoSetupOrganizationInput): Promise<SsoBreakGlassGrant[]> {
    return this.#breakGlass.findGrants(input);
  }

  /** Who one can be granted to: the organization's administrators. */
  findBreakGlassCandidates(input: SsoSetupOrganizationInput): Promise<SsoBreakGlassCandidate[]> {
    return this.#breakGlass.findCandidates(input);
  }

  /**
   * Grant one, with the date it ends. The grantor is the session this surface
   * authenticated, so a way back in is never self-served, and the attempt is
   * recorded before the grant is made.
   */
  setupGrantBreakGlass(
    input: SsoBreakGlassGrantInput,
    by: SsoAdministrator,
  ): Promise<SsoBreakGlassBinding> {
    return this.#attempted({
      by,
      action: "grantBreakGlass",
      args: { ...input },
      ceremony: (actor) => this.#breakGlass.grant(input, actor),
    });
  }

  setupRenewBreakGlass(
    input: SsoBreakGlassRenewalInput,
    by: SsoAdministrator,
  ): Promise<SsoBreakGlassRenewal> {
    return this.#attempted({
      by,
      action: "renewBreakGlass",
      args: { ...input },
      ceremony: (actor) => this.#breakGlass.renew(input, actor),
    });
  }

  /** Ending one is identity's refusal to make while it is the last way in. */
  setupRevokeBreakGlass(
    input: SsoBreakGlassBindingInput,
    by: SsoAdministrator,
  ): Promise<SsoBreakGlassBinding> {
    return this.#attempted({
      by,
      action: "revokeBreakGlass",
      args: { ...input },
      ceremony: () => this.#breakGlass.revoke(input),
    });
  }

  /**
   * Changing an organization's single sign-on takes an Enterprise plan (D09).
   * READS are deliberately never gated: a page that refuses to render cannot
   * say what it is refusing.
   */
  /** D05's tier gate: a licence decides self-hosted, the opt-in decides hosted; the
   *  answer names how the administrator asking proves a domain. */
  #assertSelfServeAvailable(
    organizationId: string,
    by?: SsoAdministrator,
  ): Promise<Extract<SsoSelfServeAvailability, { available: true }>> {
    return this.#selfServeContext.assertAvailable({ organizationId, actorId: by?.id });
  }

  /**
   * Record the attempt, then run it: somebody asking why a domain changed at
   * 03:14 needs the try, not only the ones that worked. The fact names the
   * session the surface authenticated; the row names the operator borrowing
   * that access where there is one.
   */
  async #attempted<T>({
    by,
    action,
    args,
    ceremony,
  }: {
    by: SsoAdministrator;
    action: string;
    args: Record<string, string | number | null> & { organizationId: string };
    ceremony: (actor: SsoSelfServeActor) => Promise<T>;
  }): Promise<T> {
    await this.#auditLog.record({
      userId: by.impersonatorId ?? by.id,
      organizationId: args.organizationId,
      action: `ssoSetup.${action}`,
      args: { ...args },
      targetKind: AUDIT_TARGET_KIND,
      ...(typeof args.connectionId === "string" ? { targetId: args.connectionId } : {}),
    });

    return ceremony({ userId: by.id });
  }

  /**
   * Gate, record, then run, as main's back office did: every operator verb is
   * cross-tenant, so a refused or failed attempt still leaves its row.
   */
  async #audited<T>({
    by,
    action,
    args,
    command,
  }: {
    by: SsoOperator;
    action: string;
    args: Record<string, unknown>;
    command: (operator: SsoConnectionLedgerOperator) => Promise<T>;
  }): Promise<T> {
    const operator = await this.#requireOperator(by);
    await this.#recordOperatorAction({ operator, action, args });

    return command(operator);
  }

  async #recordOperatorAction({
    operator,
    action,
    args,
  }: {
    operator: SsoConnectionLedgerOperator;
    action: string;
    args: Record<string, unknown>;
  }): Promise<void> {
    const connectionId = typeof args.connectionId === "string" ? args.connectionId : undefined;
    const organizationId =
      typeof args.organizationId === "string" ? args.organizationId : undefined;

    await this.#auditLog.record({
      userId: operator.userId,
      action: `ssoConnections.${action}`,
      args: {
        ...args,
        targetKind: AUDIT_TARGET_KIND,
        ...(connectionId === undefined ? {} : { targetId: connectionId }),
      },
      ...(organizationId === undefined ? {} : { organizationId }),
    });
  }

  /**
   * The operator, or a 404 that says nothing about why: the surface does not
   * confirm its own existence to whoever is probing it. An operator debugging
   * a customer account is still the operator, so the impersonator is who the
   * platform-operator grant is checked against.
   */
  async #requireOperator(by: SsoOperator): Promise<SsoConnectionLedgerOperator> {
    const userId = by.impersonatorId ?? by.id;
    if (!(await isPlatformOperator({ authorization: this.#authorization, userId })))
      throw new AdminSurfaceHiddenError();

    return { userId };
  }
}
