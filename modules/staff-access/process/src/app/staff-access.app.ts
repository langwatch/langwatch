import {
  AccountSuspensionApi,
  type AccountSuspensionBatchResult,
} from "@langwatch/account-suspension-contract";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import type { RestIdentity } from "@langwatch/api/hosting";
import type { RestStaffAccessGate } from "@langwatch/api/rest";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import {
  AuthApi,
  type PasskeyAssertionOptions,
  type PasskeyAssertionResponse,
} from "@langwatch/auth-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { CodingAgentApi } from "@langwatch/coding-agent-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { DigestApi } from "@langwatch/enterprise-digest-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { ExperimentApi } from "@langwatch/experiment-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { LangyApi } from "@langwatch/langy-contract";
import { LogApi } from "@langwatch/log-contract";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import { MetricApi } from "@langwatch/metric-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OpsApi } from "@langwatch/ops-contract";
import {
  OrganizationApi,
  type PlusAddressChange,
  type PlusAddressDomainsChanged,
} from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { PromptApi } from "@langwatch/prompt-contract";
import { ScenarioApi } from "@langwatch/scenario-contract";
import {
  StaffAccessApi,
  staffAccessConfig,
  StaffAccessNotFoundError,
  type StaffAccessAgent,
  type StaffAccessApi as StaffAccessApiContract,
  type StaffAccessApprovalChoice,
  type StaffAccessApprovalView,
  type StaffAccessCopyBody,
  type StaffAccessCopyReport,
  type StaffAccessDoorSession,
  type StaffAccessEnrolled,
  type StaffAccessFunctionAnswer,
  type StaffAccessFunctionList,
  type StaffAccessOperator,
  type StaffAccessOrganizationList,
  type StaffAccessOverview,
  type StaffAccessQueueSummary,
  type StaffAccessRedeemed,
  type StaffAccessRequestBody,
  type StaffAccessRequestCreated,
  type StaffAccessRequestStatusAnswer,
  type StaffAccessServerConfig,
  type StaffAccessSuspendBody,
  type StaffAccessBanDomainAnswer,
  type StaffAccessBanDomainBody,
  type StaffAccessFeatureFlagRuleAnswer,
  type StaffAccessFeatureFlagRuleBody,
  type StaffAccessPlusDomainBody,
  type StaffAccessUsage,
} from "@langwatch/staff-access-contract";
import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { TopicApi } from "@langwatch/topic-contract";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { StaffAccessChannels } from "../channels/staff-access.channels.ts";
import { StaffAccessLogFunctionReadsService } from "../features/logs/services/staff-access-log-function-reads.service.ts";
import { StaffAccessTraceFunctionReadsService } from "../features/traces/services/staff-access-trace-function-reads.service.ts";
import type { StaffAccessRepositories } from "../repositories/staff-access.repositories.ts";
import { StaffAccessActivityFunctionReadsService } from "../services/staff-access-activity-function-reads.service.ts";
import { StaffAccessAvailabilityService } from "../services/staff-access-availability.service.ts";
import { StaffAccessBanDomainService } from "../services/staff-access-ban-domain.service.ts";
import { StaffAccessBillingFunctionReadsService } from "../services/staff-access-billing-function-reads.service.ts";
import { StaffAccessCopyService } from "../services/staff-access-copy.service.ts";
import { StaffAccessDigestFunctionService } from "../services/staff-access-digest-function.service.ts";
import { StaffAccessDoorService } from "../services/staff-access-door.service.ts";
import { StaffAccessErasureFunctionService } from "../services/staff-access-erasure-function.service.ts";
import { StaffAccessExperimentFunctionReadsService } from "../services/staff-access-experiment-function-reads.service.ts";
import { StaffAccessExperimentReplayFunctionService } from "../services/staff-access-experiment-replay-function.service.ts";
import { StaffAccessFeatureFlagRuleService } from "../services/staff-access-feature-flag-rule.service.ts";
import { StaffAccessFunctionReadsService } from "../services/staff-access-function-reads.service.ts";
import { StaffAccessFunctionService } from "../services/staff-access-function.service.ts";
import { StaffAccessGateService } from "../services/staff-access-gate.service.ts";
import { StaffAccessInstantEvalFunctionService } from "../services/staff-access-instant-eval-function.service.ts";
import { StaffAccessLangyFunctionReadsService } from "../services/staff-access-langy-function-reads.service.ts";
import { StaffAccessLeaseService } from "../services/staff-access-lease.service.ts";
import { StaffAccessModelShutdownProjectsService } from "../services/staff-access-model-shutdown-projects.service.ts";
import { StaffAccessModelShutdownReadsService } from "../services/staff-access-model-shutdown-reads.service.ts";
import { StaffAccessNoticeService } from "../services/staff-access-notice.service.ts";
import { StaffAccessObservabilityFunctionReadsService } from "../services/staff-access-observability-function-reads.service.ts";
import { StaffAccessOnlineEvaluationConfigReadsService } from "../services/staff-access-online-evaluation-config-reads.service.ts";
import { StaffAccessOnlineEvaluationMoveReadsService } from "../services/staff-access-online-evaluation-move-reads.service.ts";
import { StaffAccessOpsReadService } from "../services/staff-access-ops-read.service.ts";
import { StaffAccessPeopleFunctionReadsService } from "../services/staff-access-people-function-reads.service.ts";
import { StaffAccessPlatformFunctionReadsService } from "../services/staff-access-platform-function-reads.service.ts";
import { StaffAccessPlusDomainService } from "../services/staff-access-plus-domain.service.ts";
import { StaffAccessPrivacyFunctionService } from "../services/staff-access-privacy-function.service.ts";
import { StaffAccessProviderFunctionReadsService } from "../services/staff-access-provider-function-reads.service.ts";
import { StaffAccessReadSlotsService } from "../services/staff-access-read-slots.service.ts";
import { StaffAccessRefusalTrailService } from "../services/staff-access-refusal-trail.service.ts";
import {
  StaffAccessRequestFactsService,
  type StaffAccessRequestSenders,
} from "../services/staff-access-request-facts.service.ts";
import { StaffAccessRequestService } from "../services/staff-access-request.service.ts";
import { StaffAccessRequesterService } from "../services/staff-access-requester.service.ts";
import { StaffAccessSessionService } from "../services/staff-access-session.service.ts";
import { StaffAccessStoredErrorFunctionService } from "../services/staff-access-stored-error-function.service.ts";
import { StaffAccessStoredRetentionFunctionService } from "../services/staff-access-stored-retention-function.service.ts";
import { StaffAccessSuspendService } from "../services/staff-access-suspend.service.ts";
import { StaffAccessTelemetryFunctionReadsService } from "../services/staff-access-telemetry-function-reads.service.ts";
import { StaffAccessTopicFunctionReadsService } from "../services/staff-access-topic-function-reads.service.ts";

type StaffAccessSetup = FeatureSetup<
  typeof StaffAccessModule.dependencies,
  StaffAccessServerConfig,
  StaffAccessRepositories,
  StaffAccessChannels
>;

type StaffAccessRequesterSession = Extract<StaffAccessDoorSession, { kind: "requester" }>;

/** Ops agent access (ADR-202): enrolment, passkey approval, one-hour sessions and their trail. */
export class StaffAccessModule implements StaffAccessApiContract {
  static readonly contract = StaffAccessApi;
  static readonly config = staffAccessConfig;
  static readonly dependencies = {
    /** Whether this deployment offers cloud ops, the operators, and the queue summary. */
    ops: OpsApi,
    /** The `ops_agent_access_enabled` system flag, and the one rule an approved agent sets. */
    featureFlags: FeatureFlagApi,
    /** The operator's passkey ceremonies, and members holding a live browser session. */
    auth: AuthApi,
    /** The approver's name and email, and whether an owner turned request pushes on. */
    users: UserApi,
    /** Resolves an organization by id or slug, and its members. */
    organizations: OrganizationApi,
    /** The projects a redeemed key reaches, and the ids usage is counted over. */
    projects: ProjectApi,
    /** Mints and revokes the one-hour staff key; lists an organization's keys for usage. */
    apiKeys: ApiKeyApi,
    /** The customer's audit log: approved, write, revoked and expired rows. */
    auditLog: AuditLogApi,
    /** Emails the operators; pushes to an agent's owner that a request waits. */
    notifications: NotificationService,
    codingAgents: CodingAgentApi,
    /** Gateway spend, and each virtual key's dispatch chain as its config resolves it. */
    gateway: GatewayApi,
    /** The organization's provider rows with a fingerprint of each stored key, never the key. */
    modelProviders: ModelProviderApi,
    /** Trace counts and presence for the ops functions, and usage. */
    traces: TraceApi,
    /** Stored log records and metric points that hold a field a project drops, as counts. */
    logs: LogApi,
    metrics: MetricApi,
    /** The plan and its limits beside what the organization used. */
    entitlements: EntitlementApi,
    /** Online evaluator runs and failures by error code. */
    evaluations: EvaluationApi,
    /** The TriggerSent prune's state and the sent alerts of triggers that read evaluations. */
    automations: AutomationApi,
    /** Test weekly digests mailed to one member of the approved organization. */
    digest: DigestApi,
    /**
     * Who created an online evaluator, whether it paused itself or was turned off, and a dry
     * run of the move to engines and queries.
     */
    monitors: MonitorApi,
    /** Each project's retention days and its pending retention rewrites. */
    dataRetention: DataRetentionApi,
    /**
     * How Strict batches routed to the PII redaction model ended, per day and organization, and
     * each project's model scope, which an approved support session may set.
     */
    dataPrivacy: DataPrivacyApi,
    /** Subscription facts, subscription counts and the Stripe price catalogue; Cloud only. */
    billing: BillingApi,
    /** Langy turn outcomes and one conversation's turn facts, without text. */
    langy: LangyApi,
    /** Instant Eval runs per day, for the activity functions. */
    instantEvals: InstantEvalApi,
    /** The Instant Evals monthly maximum, which an approved support session may set. */
    instantEvalJudge: InstantEvalJudgeApi,
    /** Scenario runs per project, for the activity functions. */
    scenarios: ScenarioApi,
    /** How big each experiment's runs are, as counts, bytes and times. */
    experiments: ExperimentApi,
    /** Each project's stored topic counts and how its conversations' labels resolve. */
    topics: TopicApi,
    /** The organization copy's allowlist, each read and written through its owner. */
    evaluators: EvaluatorApi,
    prompts: PromptApi,
    /** Only how many workflows run a model its provider shuts down. */
    workflows: WorkflowApi,
    datasets: DatasetApi,
    /** The one suspension operation an approved `account:suspend` session runs (ADR-209). */
    accountSuspensions: AccountSuspensionApi,
  };

  readonly #availability: StaffAccessAvailabilityService;
  readonly #requesters: StaffAccessRequesterService;
  readonly #requests: StaffAccessRequestService;
  readonly #facts: StaffAccessRequestFactsService;
  readonly #sessions: StaffAccessSessionService;
  readonly #opsRead: StaffAccessOpsReadService;
  readonly #functions: StaffAccessFunctionService;
  readonly #copies: StaffAccessCopyService;
  readonly #suspensions: StaffAccessSuspendService;
  readonly #bans: StaffAccessBanDomainService;
  readonly #flagRules: StaffAccessFeatureFlagRuleService;
  readonly #plusDomains: StaffAccessPlusDomainService;
  readonly #auth: Pick<AuthApi, "hasPasskey">;
  /** The `staff_access` door the REST runtime opens for this module's routes. */
  readonly staffAccessDoor: RestIdentity;
  /** The gate every staff key's request passes before its handler. */
  readonly staffAccessGate: RestStaffAccessGate;

  private constructor(setup: StaffAccessSetup & { now: () => Instant }) {
    const { repositories, channels, dependencies, config, now } = setup;
    const notices = StaffAccessNoticeService.create({
      ops: dependencies.ops,
      notifications: dependencies.notifications,
      users: dependencies.users,
      requesters: repositories.requesters,
      renderer: ReactEmailMailRenderer.create(),
    });
    this.#facts = StaffAccessRequestFactsService.create({ ops: dependencies.ops, now });
    const refusals = StaffAccessRefusalTrailService.create({ events: repositories.events, now });
    this.#availability = StaffAccessAvailabilityService.create({
      ops: dependencies.ops,
      featureFlags: dependencies.featureFlags,
    });
    this.#auth = dependencies.auth;
    this.#requesters = StaffAccessRequesterService.create({
      requesters: repositories.requesters,
      challenges: repositories.challenges,
      auth: dependencies.auth,
      ops: dependencies.ops,
      notices,
      now,
    });
    this.#sessions = StaffAccessSessionService.create({
      requests: repositories.requests,
      requesters: this.#requesters,
      apiKeys: dependencies.apiKeys,
      auditLog: dependencies.auditLog,
      users: dependencies.users,
      organizations: dependencies.organizations,
      notices,
      facts: this.#facts,
      now,
    });
    this.#requests = StaffAccessRequestService.create({
      requests: repositories.requests,
      requesters: this.#requesters,
      auth: dependencies.auth,
      organizations: dependencies.organizations,
      projects: dependencies.projects,
      apiKeys: dependencies.apiKeys,
      auditLog: dependencies.auditLog,
      users: dependencies.users,
      accountSuspensions: dependencies.accountSuspensions,
      notices,
      facts: this.#facts,
      sessions: this.#sessions,
      publicBaseUrl: config.publicBaseUrl ?? null,
      now,
    });
    const lease = StaffAccessLeaseService.create({
      requests: repositories.requests,
      events: repositories.events,
      requesters: this.#requesters,
      users: dependencies.users,
      organizations: dependencies.organizations,
      accountSuspensions: dependencies.accountSuspensions,
      billing: dependencies.billing,
      entitlements: dependencies.entitlements,
      refusals,
      now,
    });
    this.#opsRead = StaffAccessOpsReadService.create({
      events: repositories.events,
      ops: dependencies.ops,
      organizations: dependencies.organizations,
      projects: dependencies.projects,
      codingAgents: dependencies.codingAgents,
      gateway: dependencies.gateway,
      traces: dependencies.traces,
      apiKeys: dependencies.apiKeys,
      auth: dependencies.auth,
      refusals,
      now,
    });
    this.#functions = StaffAccessFunctionService.create({
      requests: repositories.requests,
      events: repositories.events,
      auditLog: dependencies.auditLog,
      reads: StaffAccessFunctionReadsService.create({
        organizations: dependencies.organizations,
        projects: dependencies.projects,
        featureFlags: dependencies.featureFlags,
        entitlements: dependencies.entitlements,
        traces: dependencies.traces,
        evaluations: dependencies.evaluations,
        monitors: dependencies.monitors,
        apiKeys: dependencies.apiKeys,
        ops: dependencies.ops,
        auth: dependencies.auth,
        telemetry: StaffAccessTelemetryFunctionReadsService.create({ ops: dependencies.ops }),
        langy: StaffAccessLangyFunctionReadsService.create({
          langy: dependencies.langy,
          projects: dependencies.projects,
        }),
        people: StaffAccessPeopleFunctionReadsService.create({
          organizations: dependencies.organizations,
          users: dependencies.users,
          entitlements: dependencies.entitlements,
        }),
        activity: StaffAccessActivityFunctionReadsService.create({
          organizations: dependencies.organizations,
          projects: dependencies.projects,
          codingAgents: dependencies.codingAgents,
          gateway: dependencies.gateway,
          instantEvals: dependencies.instantEvals,
          traces: dependencies.traces,
          evaluations: dependencies.evaluations,
          scenarios: dependencies.scenarios,
          auth: dependencies.auth,
          entitlements: dependencies.entitlements,
        }),
        platform: StaffAccessPlatformFunctionReadsService.create({
          ops: dependencies.ops,
          langy: dependencies.langy,
          projects: dependencies.projects,
          organizations: dependencies.organizations,
          monitors: dependencies.monitors,
          entitlements: dependencies.entitlements,
          auth: dependencies.auth,
          dataRetention: dependencies.dataRetention,
          traces: dependencies.traces,
          logs: dependencies.logs,
          metrics: dependencies.metrics,
          evaluations: dependencies.evaluations,
          evaluators: dependencies.evaluators,
          automations: dependencies.automations,
          dataPrivacy: dependencies.dataPrivacy,
          gateway: dependencies.gateway,
          modelShutdowns: StaffAccessModelShutdownReadsService.create({
            evaluators: dependencies.evaluators,
            monitors: dependencies.monitors,
            prompts: dependencies.prompts,
            workflows: dependencies.workflows,
            modelProviders: dependencies.modelProviders,
            projects: dependencies.projects,
          }),
          modelShutdownProjects: StaffAccessModelShutdownProjectsService.create(dependencies),
          billing: dependencies.billing,
          lease,
        }),
        billing: StaffAccessBillingFunctionReadsService.create({ billing: dependencies.billing }),
        experiments: StaffAccessExperimentFunctionReadsService.create({
          projects: dependencies.projects,
          experiments: dependencies.experiments,
        }),
        experimentReplay: StaffAccessExperimentReplayFunctionService.create({
          projects: dependencies.projects,
          ops: dependencies.ops,
        }),
        erasures: StaffAccessErasureFunctionService.create({
          organizations: dependencies.organizations,
          projects: dependencies.projects,
          traces: dependencies.traces,
        }),
        observability: StaffAccessObservabilityFunctionReadsService.create({ channels }),
        platformTraces: StaffAccessTraceFunctionReadsService.create({
          tempo: channels.tempo,
          slots: StaffAccessReadSlotsService.create({
            store: "traces",
            events: repositories.events,
            now,
          }),
          projects: dependencies.projects,
          organizations: dependencies.organizations,
        }),
        logs: StaffAccessLogFunctionReadsService.create({
          logs: channels.logs,
          slots: StaffAccessReadSlotsService.create({
            store: "logs",
            events: repositories.events,
            now,
          }),
          projects: dependencies.projects,
          organizations: dependencies.organizations,
        }),
        providers: StaffAccessProviderFunctionReadsService.create({
          modelProviders: dependencies.modelProviders,
          gateway: dependencies.gateway,
          projects: dependencies.projects,
          organizations: dependencies.organizations,
        }),
        topics: StaffAccessTopicFunctionReadsService.create({
          projects: dependencies.projects,
          topics: dependencies.topics,
        }),
        onlineEvaluationMove: StaffAccessOnlineEvaluationMoveReadsService.create({
          monitors: dependencies.monitors,
        }),
        onlineEvaluations: StaffAccessOnlineEvaluationConfigReadsService.create({
          projects: dependencies.projects,
          monitors: dependencies.monitors,
          featureFlags: dependencies.featureFlags,
          modelProviders: dependencies.modelProviders,
        }),
        digest: StaffAccessDigestFunctionService.create({ digest: dependencies.digest }),
        instantEval: StaffAccessInstantEvalFunctionService.create({
          judge: dependencies.instantEvalJudge,
        }),
        privacy: StaffAccessPrivacyFunctionService.create({
          projects: dependencies.projects,
          dataPrivacy: dependencies.dataPrivacy,
        }),
        storedErrors: StaffAccessStoredErrorFunctionService.create({
          evaluations: dependencies.evaluations,
          experiments: dependencies.experiments,
          scenarios: dependencies.scenarios,
        }),
        storedRetention: StaffAccessStoredRetentionFunctionService.create({
          projects: dependencies.projects,
          dataRetention: dependencies.dataRetention,
          now,
        }),
      }),
      refusals,
      now,
    });
    this.#copies = StaffAccessCopyService.create({
      requests: repositories.requests,
      events: repositories.events,
      ledger: repositories.copyLedger,
      ops: dependencies.ops,
      availability: this.#availability,
      organizations: dependencies.organizations,
      projects: dependencies.projects,
      evaluators: dependencies.evaluators,
      monitors: dependencies.monitors,
      prompts: dependencies.prompts,
      datasets: dependencies.datasets,
      auditLog: dependencies.auditLog,
      refusals,
      now,
    });
    this.#suspensions = StaffAccessSuspendService.create({
      requests: repositories.requests,
      events: repositories.events,
      requesters: this.#requesters,
      sessions: this.#sessions,
      accountSuspensions: dependencies.accountSuspensions,
      refusals,
      lease,
      now,
    });
    this.#flagRules = StaffAccessFeatureFlagRuleService.create({
      requests: repositories.requests,
      events: repositories.events,
      sessions: this.#sessions,
      featureFlags: dependencies.featureFlags,
      organizations: dependencies.organizations,
      refusals,
      now,
    });
    this.#bans = StaffAccessBanDomainService.create({
      requests: repositories.requests,
      events: repositories.events,
      sessions: this.#sessions,
      organizations: dependencies.organizations,
      refusals,
      lease,
      now,
    });
    this.#plusDomains = StaffAccessPlusDomainService.create({
      requests: repositories.requests,
      events: repositories.events,
      sessions: this.#sessions,
      organizations: dependencies.organizations,
      refusals,
      now,
    });
    this.staffAccessDoor = StaffAccessDoorService.create({
      availability: this.#availability,
      requesters: this.#requesters,
      sessions: this.#sessions,
      ops: dependencies.ops,
      refusals,
      now,
    });
    this.staffAccessGate = StaffAccessGateService.create({
      availability: this.#availability,
      sessions: this.#sessions,
      events: repositories.events,
      ops: dependencies.ops,
      auditLog: dependencies.auditLog,
      refusals,
      now,
    });
  }

  /** `now` is a test's clock; the process runs on the wall clock. */
  static create(setup: StaffAccessSetup & { now?: () => Instant }): StaffAccessModule {
    return new StaffAccessModule({
      ...setup,
      now: setup.now ?? nowInstant,
    });
  }

  /** Binds the request pipeline's own senders. */
  connectRequestFacts(senders: StaffAccessRequestSenders): void {
    this.#facts.connect(senders);
  }

  async overview({ actor }: StaffAccessOperator): Promise<StaffAccessOverview> {
    const { userId } = await this.#availability.operatorOf({ actor });
    const [hasPasskey, requesters, sessions, awaitingYou] = await Promise.all([
      this.#auth.hasPasskey({ userId }),
      this.#requesters.findForOwner({ userId }),
      this.#sessions.findRecentSessions({ viewerUserId: userId }),
      this.#sessions.findAwaitingApproval({ userId }),
    ]);
    return { hasPasskey, requesters, sessions, awaitingYou };
  }

  async enrolOptions({ actor }: StaffAccessOperator): Promise<PasskeyAssertionOptions> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#requesters.enrolOptions({ userId });
  }

  async enrol({
    actor,
    name,
    assertion,
  }: StaffAccessOperator & {
    name: string;
    assertion: PasskeyAssertionResponse;
  }): Promise<StaffAccessEnrolled> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#requesters.enrol({ userId, name, assertion });
  }

  async revokeRequester({
    actor,
    requesterId,
  }: StaffAccessOperator & { requesterId: string }): Promise<{ ok: true }> {
    const { userId } = await this.#availability.operatorOf({ actor });
    await this.#sessions.revokeRequester({ userId, requesterId });
    return { ok: true };
  }

  async getApprovalRequest({
    actor,
    requestId,
  }: StaffAccessOperator & { requestId: string }): Promise<StaffAccessApprovalView> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#requests.getApprovalRequest({ userId, requestId });
  }

  async approvalOptions({
    actor,
    ...choice
  }: StaffAccessOperator & StaffAccessApprovalChoice): Promise<PasskeyAssertionOptions> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#requests.approvalOptions({ userId, choice });
  }

  async approve({
    actor,
    assertion,
    ...choice
  }: StaffAccessOperator &
    StaffAccessApprovalChoice & {
      assertion: PasskeyAssertionResponse;
    }): Promise<StaffAccessApprovalView> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#requests.approve({ userId, choice, assertion });
  }

  async deny({
    actor,
    requestId,
  }: StaffAccessOperator & { requestId: string }): Promise<StaffAccessApprovalView> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#requests.deny({ userId, requestId });
  }

  async revokeSession({
    actor,
    requestId,
  }: StaffAccessOperator & { requestId: string }): Promise<{ ok: true }> {
    const { userId } = await this.#availability.operatorOf({ actor });
    await this.#sessions.revokeSession({ userId, requestId });
    return { ok: true };
  }

  async revokeAll({
    actor,
    confirmation,
  }: StaffAccessOperator & { confirmation: string }): Promise<{ revoked: number; failed: number }> {
    const { userId } = await this.#availability.operatorOf({ actor });
    return this.#sessions.revokeAll({ userId, confirmation });
  }

  async createRequest({
    session,
    body,
  }: StaffAccessAgent & { body: StaffAccessRequestBody }): Promise<StaffAccessRequestCreated> {
    const requester = requesterOf(session);
    const bannedDomains = await this.#bans.signableDomains({ domains: body.bannedDomains ?? [] });
    const featureFlagRule = body.featureFlagRule
      ? await this.#flagRules.getSignableRule({ rule: body.featureFlagRule })
      : undefined;
    const plusAddressDomains = await this.#plusDomains.signableDomains({
      change: body.plusAddressChange,
      domains: body.plusAddressDomains ?? [],
    });
    return this.#requests.createRequest({
      requesterId: requester.requesterId,
      ownerUserId: requester.ownerUserId,
      body: {
        ...body,
        bannedDomains,
        plusAddressDomains,
        ...(featureFlagRule ? { featureFlagRule } : {}),
      },
      ipAddress: requester.ipAddress,
    });
  }

  async getRequestStatus({
    session,
    requestId,
  }: StaffAccessAgent & { requestId: string }): Promise<StaffAccessRequestStatusAnswer> {
    const { requesterId } = requesterOf(session);
    return this.#requests.getRequestStatus({ requesterId, requestId });
  }

  async redeem({
    session,
    requestId,
    codeVerifier,
  }: StaffAccessAgent & { requestId: string; codeVerifier: string }): Promise<StaffAccessRedeemed> {
    const requester = requesterOf(session);
    return this.#requests.redeem({
      requesterId: requester.requesterId,
      requestId,
      codeVerifier,
      ipAddress: requester.ipAddress,
    });
  }

  async endSession({
    session,
    requestId,
  }: StaffAccessAgent & { requestId: string }): Promise<{ ended: true }> {
    return this.#sessions.endByAgent({
      requestId,
      ...(session.kind === "requester"
        ? { requesterId: session.requesterId }
        : { opsRequestId: session.requestId }),
    });
  }

  async withdrawRequest({
    session,
    requestId,
  }: StaffAccessAgent & { requestId: string }): Promise<{ withdrawn: true }> {
    const { requesterId } = requesterOf(session);
    return this.#requests.withdrawRequest({ requesterId, requestId });
  }

  async listFunctions(_input: StaffAccessAgent): Promise<StaffAccessFunctionList> {
    return this.#functions.listFunctions();
  }

  callFunction(
    input: StaffAccessAgent & { name: string; input: unknown; signal?: AbortSignal | undefined },
  ): Promise<StaffAccessFunctionAnswer> {
    return this.#functions.callFunction(input);
  }

  listOrganizations(
    input: StaffAccessAgent & { query?: string; limit?: number; cursor?: string },
  ): Promise<StaffAccessOrganizationList> {
    return this.#opsRead.listOrganizations(input);
  }

  getOrganizationUsage(
    input: StaffAccessAgent & { organization: string },
  ): Promise<StaffAccessUsage> {
    return this.#opsRead.getOrganizationUsage(input);
  }

  getQueueSummary(input: StaffAccessAgent): Promise<StaffAccessQueueSummary> {
    return this.#opsRead.getQueueSummary(input);
  }

  copyOrganization(
    input: StaffAccessAgent & { body: StaffAccessCopyBody },
  ): Promise<StaffAccessCopyReport> {
    return this.#copies.copyOrganization(input);
  }

  suspendAccount(
    input: StaffAccessAgent & { body: StaffAccessSuspendBody },
  ): Promise<AccountSuspensionBatchResult> {
    return this.#suspensions.suspendAccount(input);
  }

  banEmailDomains(
    input: StaffAccessAgent & { body: StaffAccessBanDomainBody },
  ): Promise<StaffAccessBanDomainAnswer> {
    return this.#bans.banEmailDomains(input);
  }

  setFeatureFlagRule(
    input: StaffAccessAgent & { body: StaffAccessFeatureFlagRuleBody },
  ): Promise<StaffAccessFeatureFlagRuleAnswer> {
    return this.#flagRules.setFeatureFlagRule(input);
  }

  changePlusAddressDomains(
    input: StaffAccessAgent & { change: PlusAddressChange; body: StaffAccessPlusDomainBody },
  ): Promise<PlusAddressDomainsChanged> {
    return this.#plusDomains.changePlusAddressDomains(input);
  }

  sweepExpiredSessions({ at }: { at: number }): Promise<{ audited: number }> {
    return this.#sessions.sweepExpiredSessions({
      at: Temporal.Instant.fromEpochMilliseconds(at),
    });
  }
}

/** Only a requester key asks, checks or redeems; an ops token is no requester. */
function requesterOf(session: StaffAccessDoorSession): StaffAccessRequesterSession {
  if (session.kind !== "requester") throw new StaffAccessNotFoundError();
  return session;
}
