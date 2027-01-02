/**
 * A staff access module over real repositories, the real account suspension module and stand-in
 * peers: operators, passkeys, an organization, a clock, and recorders for audit, mail and keys.
 */
import { createHash, randomUUID } from "node:crypto";

import type { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import { ClientAddress } from "@langwatch/api/policy";
import type { AuditLogApi, RecordAuditLogCommand } from "@langwatch/audit-log-contract";
import {
  type AuthApi,
  type PasskeyAssertionResponse,
  PasskeyAssertionRefusedError,
} from "@langwatch/auth-contract";
import { namesOrganization, type StaffAccessScope } from "@langwatch/authz-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { CodingAgentApi } from "@langwatch/coding-agent-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import {
  type DigestApi,
  type DigestMemberTestsInput,
  DigestMemberNotFoundError,
} from "@langwatch/enterprise-digest-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type {
  FeatureFlagApi,
  FeatureFlagRules,
  FeatureFlagTarget,
} from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  type LangyApi,
  LangyConversationNotFoundError,
  type LangyTurnOutcomeCount,
  type LangyTurnOutcomeCounts,
} from "@langwatch/langy-contract";
import type { LogApi } from "@langwatch/log-contract";
import type { MetricApi } from "@langwatch/metric-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type {
  NotificationService,
  RequestWebPushDeliveryCommand,
  SendEmailCommand,
} from "@langwatch/notification-contract";
import type { OpsApi } from "@langwatch/ops-contract";
import type {
  OrganizationApi,
  OrganizationIdPage,
  OrganizationIdPageInput,
} from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import type {
  StaffAccessApprovalChoice,
  StaffAccessDoorSession,
} from "@langwatch/staff-access-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type Instant, Temporal, toDate } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { MemoryStaffAccessChannels } from "../../../channels/memory/memory.staff-access.channels.ts";
import type { StaffAccessChannels, TempoTarget } from "../../../channels/staff-access.channels.ts";
import type { RecordStaffAccessRequestChangedCommandData } from "../../../eventing/staff-access-request.commands.ts";
import type { StaffAccessRepositories } from "../../../repositories/staff-access.repositories.ts";
import type { StaffAccessRequestSenders } from "../../../services/staff-access-request-facts.service.ts";
import { StaffAccessModule } from "../../staff-access.app.ts";
import { copyCatalog } from "./copy-catalog.ts";
import { activityPeers, type ActivityAsk } from "./staff-access-activity-peers.ts";
import { erasureAnswers, erasurePeer } from "./staff-access-erasure-peers.ts";
import { experimentPeer, experimentPeerState } from "./staff-access-experiment-peers.ts";
import {
  modelPeers,
  modelRunPeers,
  modelRunState,
  monitorPromptConditionsAfter,
} from "./staff-access-model-peers.ts";
import { type OperatorGrantReads, operatorGrants } from "./staff-access-operator-grants.ts";
import {
  platformPeers,
  platformPeerState,
  type PlatformPeerState,
} from "./staff-access-platform-peers.ts";
import { privacyPeer, privacyPeerState } from "./staff-access-privacy-peers.ts";
import { providerPeers, providerPeerState } from "./staff-access-provider-peers.ts";
import { storedErrorPeer, storedErrorPeerState } from "./staff-access-stored-error-peers.ts";
import {
  projectIdPagePeer,
  storedRetentionPeer,
  storedRetentionPeerState,
} from "./staff-access-stored-retention-peers.ts";
import { installAccountSuspensions, suspensionPeerState } from "./staff-access-suspension-peers.ts";
import { topicPeer, topicPeerState } from "./staff-access-topic-peers.ts";

export const OLIVIA = "user_olivia";
export const PEDRO = "user_pedro";
export const ACME = { id: "org_acme", slug: "acme", name: "ACME" };
export const GLOBEX = { id: "org_globex", slug: "globex", name: "Globex" };
export const INITECH = { id: "org_initech", slug: "initech", name: "Initech" };
export const AGENT_IP = "203.0.113.7";
/** An active member of ACME the digest stand-in mails, and a person who is in no organization. */
export const DIGEST_MEMBER = "user_acme_member";
export const DIGEST_STRANGER = "user_stranger";
export const VERIFIER = "v".repeat(43);
export const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

/** A fake passkey: it "signs" any challenge it is handed, with or without user verification. */
export function assertionOver({
  challenge,
  userVerified = true,
}: {
  challenge: string;
  userVerified?: boolean;
}): PasskeyAssertionResponse {
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge })).toString(
    "base64url",
  );
  return {
    id: "credential1",
    rawId: "credential1",
    type: "public-key",
    response: {
      clientDataJSON,
      authenticatorData: userVerified ? "dXY" : "bm8",
      signature: "c2lnbmVk",
    },
    clientExtensionResults: {},
  };
}

/** The challenge a fake assertion was made over. */
function challengeOf(response: PasskeyAssertionResponse): string {
  const parsed = JSON.parse(
    Buffer.from(response.response.clientDataJSON, "base64url").toString("utf8"),
  ) as { challenge: string };
  return parsed.challenge;
}

export type StaffAccessWorld = ReturnType<typeof staffAccessWorld>;

type BannedDomainsPeer = Pick<
  OrganizationApi,
  "findBannedEmailDomains" | "findListedBannedEmailDomains" | "banEmailDomains"
>;

type PlusAddressDomainsPeer = Pick<
  OrganizationApi,
  "findPlusAddressDomains" | "findListedPlusAddressDomains" | "changePlusAddressDomains"
>;

export function staffAccessWorld({
  repositories,
  publicBaseUrl = "https://app.langwatch.test",
  billing = createApiFixture<BillingApi>({}),
  tempo = { configured: false },
  pageProjects,
  bans = createApiFixture<BannedDomainsPeer>({}),
  channels = MemoryStaffAccessChannels.create(),
  extraOrganizations = [],
  plusDomains = createApiFixture<PlusAddressDomainsPeer>({}),
}: {
  repositories: StaffAccessRepositories;
  publicBaseUrl?: string;
  /** Billing as the billing functions read it; every operation is unconfigured by default. */
  billing?: BillingApi;
  /** The trace store the deployment names; none by default. */
  tempo?: TempoTarget;
  /** Each organization's projects and their page slugs; one per organization by default. */
  pageProjects?: ReadonlyMap<string, readonly { id: string; slug: string }[]>;
  /** Organization's banned domains: the real module in the ban suite, unconfigured elsewhere. */
  bans?: BannedDomainsPeer;
  /** Prometheus as the deployment names it; none by default. */
  channels?: StaffAccessChannels;
  /** More organizations beside ACME, Globex and Initech, for slug and name resolution. */
  extraOrganizations?: readonly { id: string; slug: string; name: string }[];
  /** Organization's plus-address allowlist: the real module in the plus suite (ADR-221). */
  plusDomains?: PlusAddressDomainsPeer;
}) {
  const state = {
    at: Temporal.Instant.from("2026-11-02T10:00:00Z") as Instant,
    cloudOps: true,
    flag: true,
    /** `<flag key>/<project id>` pairs a project-targeted flag read answers off for. */
    projectFlagsOff: new Set<string>(),
    /** System-targeted flags that answer other than `flag`, by key. */
    systemFlags: new Map<string, boolean>(),
    /** Each project's resolved model default, keyed `<project id>/<feature key>`. */
    modelDefaults: new Map<string, string>(),
    /** Every model default read, as `<project id>/<feature key>`. */
    modelDefaultAsks: [] as string[],
    /** The read ops makes of authz's operator grants; who holds one is authz's own. */
    operatorReads: { unreadable: false, onRead: null } as OperatorGrantReads,
    passkeys: new Set([OLIVIA]),
    audit: [] as RecordAuditLogCommand[],
    auditRefused: false,
    /** Refuses only this action in this organization, counting each refused try. */
    auditRefusedFor: null as { organizationId: string; action: string } | null,
    auditRefusedTries: 0,
    /** Organizations the organization owner no longer answers for. */
    organizationsGone: new Set<string>(),
    usersRefused: false,
    keyRevokeRefused: new Set<string>(),
    mail: [] as SendEmailCommand[],
    pushes: [] as RequestWebPushDeliveryCommand[],
    pushRefused: false,
    /** Every step of a request recorded for its owner's open page. */
    steps: [] as RecordStaffAccessRequestChangedCommandData[],
    stepsRefused: false,
    /** Each person's staff access notification choice; absent means they never chose. */
    notificationChoices: new Map<string, "enabled" | "declined">(),
    notificationChoicesRefused: false,
    minted: [] as { apiKeyId: string; organizationId: string; kind: string; expiresAt: Date }[],
    revokedKeys: [] as string[],
    activityAsks: [] as ActivityAsk[],
    clickHouseErrorAsks: [] as Parameters<OpsApi["findClickHouseQueryErrors"]>[0][],
    platform: platformPeerState(),
    experiments: experimentPeerState(),
    storedErrors: storedErrorPeerState(),
    storedRetention: storedRetentionPeerState(),
    topics: topicPeerState(),
    /** What models.shutdown_projects read, and which projects are quiet. */
    modelRuns: modelRunState(),
    providers: providerPeerState(),
    /** The suspension store is down: a whole run fails, as no person's refusal would. */
    suspendRefused: false,
    /** People whose account has no email. */
    withoutEmail: new Set<string>(),
    /** What a lease's guards read (ADR-219): new accounts and their own organizations. */
    lease: leasePeerState(),
    /** What the account suspension module's own peers answer about the people it suspends. */
    suspension: suspensionPeerState(),
    /** Each stored flag's targeting rules, as the operator catalogue lists them (ADR-222). */
    flagRules: new Map<string, FeatureFlagRules>(),
    /** Every rule write, in order, with who it names as the last editor. */
    flagWrites: [] as { key: string; rules: FeatureFlagRules; lastEditedBy: string | null }[],
    /** Every test digest call the digest module was asked for, with the audit rows before it. */
    digestTests: [] as (DigestMemberTestsInput & { auditRowsBefore: number })[],
    /** What data privacy was asked about each project's PII model scope. */
    privacy: privacyPeerState(),
    /** Every monthly maximum the judge was asked to set, with the audit rows before it. */
    judgeMaximums: [] as (Parameters<InstantEvalJudgeApi["setMonthlyMaximum"]>[0] & {
      auditRowsBefore: number;
    })[],
    /** The event log's runs per tenant as ops counts them, and every count and replay asked. */
    replay: {
      runsByTenant: new Map<string, number>(),
      discoveries: [] as Parameters<OpsApi["discoverAggregates"]>[0][],
      starts: [] as (Parameters<OpsApi["startReplay"]>[0] & { auditRowsBefore: number })[],
    },
    erasures: erasureAnswers(),
  };

  const billingPeer = leaseBilling({ billing, lease: state.lease, platform: state.platform });

  const operators = operatorGrants({ holders: [OLIVIA, PEDRO], reads: state.operatorReads });

  const ops = createApiFixture<OpsApi>({
    offersCloudOps: () => state.cloudOps,
    listPlatformOperators: () => operators.list(),
    ...platformPeers.ops(state.platform),
    discoverAggregates: async (input) => {
      state.replay.discoveries.push(input);
      return {
        projections: input.projectionNames.map((projectionName) => ({
          projectionName,
          aggregateCount: 0,
          tenantBreakdown: [...state.replay.runsByTenant]
            .filter(([tenantId]) => input.tenantIds.includes(tenantId))
            .map(([tenantId, aggregateCount]) => ({ tenantId, aggregateCount })),
        })),
      };
    },
    startReplay: async (input) => {
      state.replay.starts.push({ ...input, auditRowsBefore: state.audit.length });
      return { runId: `replayrun_${state.replay.starts.length}` };
    },
    countQueueGroupsForTenants: async ({ tenantIds }) => [
      {
        queueName: "events",
        pendingGroups: tenantIds.length,
        blockedGroups: 0,
        activeGroups: 1,
        parkedGroups: 0,
        dlqGroups: 1,
        pendingJobs: 2,
        oldestPendingAt: Date.parse("2026-11-02T09:00:00Z"),
      },
    ],
    findClickHouseQueryErrors: async (input) => {
      state.clickHouseErrorAsks.push(input);
      return [
        {
          queryShapeId: "1234567890",
          source: "lwql",
          code: 241,
          codeName: "MEMORY_LIMIT_EXCEEDED",
          count: 5,
          p95Ms: 812,
          maxMemoryBytes: 10_000_000,
          rowsRead: 4_000,
          projectIds: [`${ACME.id}_project`],
          lastAt: Date.parse("2026-11-02T09:45:00Z"),
        },
      ];
    },
    getClickHouseHealth: async () => ({
      nodes: 2,
      replicas: { tables: 4, readonly: 0, sessionExpired: 0, maxDelaySeconds: 1, maxQueueSize: 3 },
      merges: { running: 1, longestSeconds: 12, pendingMutations: 0 },
      disks: { count: 2, totalBytes: 1_000, freeBytes: 400, lowestFreeRatio: 0.3 },
      memory: { residentBytes: 600, totalBytes: 1_000 },
      tables: [
        { table: "stored_spans", activeParts: 40, maxPartsInPartition: 12, bytesOnDisk: 900 },
        { table: "trace_summaries", activeParts: 8, maxPartsInPartition: 4, bytesOnDisk: 100 },
      ],
    }),
    listQueues: async () => [
      {
        name: "events",
        displayName: "Events",
        pendingGroupCount: 1,
        blockedGroupCount: 0,
        activeGroupCount: 2,
        parkedGroupCount: 0,
        totalPendingJobs: 3,
        dlqCount: 0,
      },
    ],
  } as Partial<OpsApi>);

  const auth = createApiFixture<AuthApi>({
    hasPasskey: async ({ userId }) => state.passkeys.has(userId),
    passkeyAssertionOptions: async ({ challenge }) => ({
      challenge,
      rpId: "langwatch.test",
      timeout: 60_000,
      userVerification: "required",
      allowCredentials: [{ id: "credential1", type: "public-key" }],
    }),
    verifyPasskeyAssertion: async ({ userId, challenge, response }) => {
      if (!state.passkeys.has(userId)) {
        throw new PasskeyAssertionRefusedError({ reason: "unknown_credential" });
      }
      if (response.response.authenticatorData !== "dXY") {
        throw new PasskeyAssertionRefusedError({ reason: "user_verification_missing" });
      }
      if (challengeOf(response) !== challenge) {
        throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
      }
      return { credentialId: "credential1" };
    },
    countUsageForMembers: async ({ memberUserIds }) => ({ signedInUsers: memberUserIds.length }),
    findSignInFacts: async ({ email }) =>
      email === "olivia@acme.test"
        ? [
            {
              userId: "user_acme_olivia",
              createdAt: Date.parse("2026-01-01T00:00:00Z"),
              lastSignInAt: Date.parse("2026-11-01T07:00:00Z"),
              methods: ["password", "google"],
              passkeys: 1,
              twoStepEnabled: false,
              locked: false,
              deactivated: false,
            },
          ]
        : [],
    ...activityPeers.auth(),
  });

  const copy = copyCatalog();
  const platformMonitors = platformPeers.monitors(state.platform);
  const summaries = [ACME, GLOBEX, INITECH, ...extraOrganizations].map((organization) => ({
    ...organization,
    createdAt: Temporal.Instant.from("2025-01-01T00:00:00Z"),
  }));
  const organizations = createApiFixture<OrganizationApi>({
    findInviteFacts: async ({ organizationId }) =>
      isOwnOrganization(organizationId)
        ? leaseInviteFacts({ lease: state.lease, organizationId })
        : peopleInviteFacts({ organizationId }),
    findPendingInvitesForEmail: async ({ email }) =>
      state.lease.invitedEmails.has(email.toLowerCase())
        ? [{ organizationId: ACME.id, inviteId: "invite_lease" }]
        : [],
    listMembers: async (input) =>
      isOwnOrganization(input.organizationId)
        ? leaseMembers({ lease: state.lease, organizationId: input.organizationId })
        : peopleMembers(input),
    getInvitedMemberIds: async ({ organizationId }) => ({
      memberUserIds: [],
      invitedUserIds: organizationId === ACME.id ? ["user_acme_ben"] : [],
    }),
    organizationIdsForMember: async (input) => peopleOrganizationIds(input),
    listAllIds: async (input) =>
      organizationIdPage({ ids: summaries.map((summary) => summary.id), input }),
    countMemberSeats: async ({ organizationId }) => peopleSeats({ organizationId }),
    findProvisioningSummary: async (id: string) =>
      state.organizationsGone.has(id)
        ? null
        : (summaries.find((summary) => summary.id === id) ?? null),
    listProvisioningSummaries: async () => summaries,
    getAllMembers: async () => [{ id: "member_1" }, { id: "member_2" }] as never,
    findForOperators: async ({ organizationIds }) =>
      summaries
        .filter((summary) => organizationIds.includes(summary.id))
        .map((summary) => ({ ...summary, memberCount: 2, administratorEmails: [] })),
    getOpsSnapshot: async ({ organizationId }) => ({
      organizationId,
      createdAt: Date.parse("2025-01-01T00:00:00Z"),
      membersCount: 2,
      pendingInvitesCount: 1,
      teamsCount: 1,
      projectIds: [`${organizationId}_project`],
    }),
    listTeams: copy.organizations.listTeams as never,
    findBannedEmailDomains: () => bans.findBannedEmailDomains(),
    findListedBannedEmailDomains: (input) => bans.findListedBannedEmailDomains(input),
    banEmailDomains: (input) => bans.banEmailDomains(input),
    findPlusAddressDomains: () => plusDomains.findPlusAddressDomains(),
    findListedPlusAddressDomains: (input) => plusDomains.findListedPlusAddressDomains(input),
    changePlusAddressDomains: (input) => plusDomains.changePlusAddressDomains(input),
  });

  const projects = createApiFixture<ProjectApi>({
    listByOrganization: copy.projects.listByOrganization as never,
    findById: copy.projects.findById as never,
    createInOrganization: copy.projects.createInOrganization as never,
    listIdsByOrganization: async ({ organizationId }) => [`${organizationId}_project`],
    findLiveNonGovernanceIdsByOrganization: async ({ organizationId }) => [
      `${organizationId}_project`,
    ],
    ...platformPeers.projectNames(state.platform),
    ...projectIdPagePeer(state.storedRetention),
    ...(pageProjects ? pageProjectPeers(pageProjects) : {}),
  });

  let keyCounter = 0;
  const apiKeys = createApiFixture<ApiKeyApi>({
    mintStaffAccessKey: async ({ organizationId, kind, expiresAt }) => {
      keyCounter += 1;
      const apiKeyId = `key_${randomUUID()}`;
      state.minted.push({ apiKeyId, organizationId, kind, expiresAt });
      return { token: `sk-lw-staff-${keyCounter}`, apiKeyId };
    },
    revokeStaffAccessKey: async ({ apiKeyId }) => {
      if (state.keyRevokeRefused.has(apiKeyId)) throw new Error("api key store unavailable");
      state.revokedKeys.push(apiKeyId);
    },
    findKeyFactsForOrganization: async () => [
      {
        id: "key_customer",
        kind: "service",
        projectId: `${ACME.id}_project`,
        createdAt: Date.parse("2026-01-01T00:00:00Z"),
        lastUsedAt: Date.parse("2026-11-01T09:00:00Z"),
        expiresAt: null,
        revokedAt: null,
        permissions: ["traces:create"],
      },
    ],
    listAll: async (): Promise<ApiKey[]> => [
      {
        id: "key_customer",
        name: "CI",
        description: null,
        organizationId: ACME.id,
        userId: null,
        createdByUserId: null,
        createdByDeviceLabel: null,
        lookupId: "lookup_customer",
        permissionMode: "all",
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: toDate(Temporal.Instant.from("2026-11-01T09:00:00Z")),
        ingestSourceType: null,
        ingestionTemplateId: null,
        createdAt: toDate(Temporal.Instant.from("2026-01-01T00:00:00Z")),
        updatedAt: toDate(Temporal.Instant.from("2026-01-01T00:00:00Z")),
        grants: [],
      },
    ],
  });

  const auditLog = createApiFixture<AuditLogApi>({
    record: async (command) => {
      if (state.auditRefused) throw new Error("audit log unavailable");
      const refused = state.auditRefusedFor;
      if (
        refused &&
        command.organizationId === refused.organizationId &&
        command.action === refused.action
      ) {
        state.auditRefusedTries++;
        throw new Error("audit log unavailable");
      }
      state.audit.push(command);
      return { id: `audit_${state.audit.length}`, occurredAt: 0 };
    },
    hasRecordedSince: async ({ userId, action, targetKind, targetId, organizationId }) =>
      state.audit.some(
        (row) =>
          row.userId === userId &&
          row.action === action &&
          row.targetKind === targetKind &&
          row.targetId === targetId &&
          (organizationId === undefined || row.organizationId === organizationId),
      ),
  });

  const notifications = createApiFixture<NotificationService>({
    sendEmail: async (command) => {
      state.mail.push(command);
    },
    requestWebPushDelivery: pushRecorder(state),
  });

  /** The real account suspension module, installed on first use; staff access calls its Api. */
  let installed: Promise<AccountSuspensionApi> | undefined;
  const accountSuspensions = () =>
    (installed ??= installAccountSuspensions({
      isOperator: async (userId) =>
        (await operators.list()).some((holder) => holder.userId === userId),
      withoutEmail: state.withoutEmail,
      suspension: state.suspension,
    }));

  const app = StaffAccessModule.create({
    repositories,
    channels: { ...channels, tempo },
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    config: {
      publicBaseUrl,
      prometheusQueryEndpoint: undefined,
      tempoQueryEndpoint: undefined,
      logReaderEndpoint: undefined,
      logReaderTokenFile: undefined,
    },
    dependencies: {
      ops,
      langy: langyStandIn(state.platform),
      dataRetention: platformPeers.dataRetention(storedRetentionPeer(state.storedRetention)),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key, target) => flagReadOf({ state, key, target }),
        findEnabledFlagsForOrganization: async () => ["release_trace_media_extraction"],
        listOperatorCatalogue: async () => ({
          flags: [...state.flagRules].map(([key, rules]) => ({
            key,
            scope: "PRODUCT" as const,
            defaultValue: false,
            description: key,
            family: null,
            storedValue: false,
            rules,
            envOverride: null,
            effective: false,
            lastEditedBy: null,
            updatedAt: null,
          })),
          families: [],
        }),
        setRules: async ({ key, rules, lastEditedBy }) => {
          state.flagRules.set(key, rules);
          state.flagWrites.push({ key, rules, lastEditedBy });
        },
      }),
      auth,
      users: usersOver(state),
      organizations,
      projects,
      apiKeys,
      auditLog,
      notifications,
      codingAgents: createApiFixture<CodingAgentApi>({
        countUsage: async ({ since }) => ({
          sessions: since !== undefined && since > Date.parse("2026-10-20T00:00:00Z") ? 4 : 9,
          lastSessionAt: Date.parse("2026-11-01T08:00:00Z"),
        }),
        ...activityPeers.codingAgents(state.activityAsks),
      }),
      gateway: createApiFixture<GatewayApi>({
        countUsage: async () => ({ requests: 120, spendUsd: 3.5 }),
        ...activityPeers.gateway(state.activityAsks),
        ...providerPeers.gateway(state.providers),
        ...platformPeers.piiLedger(state.platform),
        findAttachedGuardrails: modelRunPeers.guardrails,
      }),
      modelProviders: createApiFixture<ModelProviderApi>({
        ...providerPeers.modelProviders(state.providers),
        countDefaultsByModel: modelPeers.defaults,
        findResolvedDefault: async ({ projectId, featureKey }) => {
          state.modelDefaultAsks.push(`${projectId}/${featureKey}`);
          const model = state.modelDefaults.get(`${projectId}/${featureKey}`);
          return model ? { model, source: "role_default", scope: "project" } : null;
        },
      }),
      traces: createApiFixture<TraceApi>({
        countUsage: async () => ({ traces: 42, spans: 300 }),
        ...erasurePeer({ erasures: state.erasures, audit: state.audit }),
        countIngestionByProject: modelRunPeers.ingestion(state.modelRuns),
        findTracePresence: async ({ projectId, traceId }) =>
          traceId === "trace_stored"
            ? [
                {
                  projectId,
                  traceId,
                  firstSeenAt: Date.parse("2026-11-02T09:00:00Z"),
                  lastSeenAt: Date.parse("2026-11-02T09:00:05Z"),
                  spanCount: 7,
                },
              ]
            : [],
        ...platformPeers.traceStarts(state.platform),
        ...platformPeers.storedSpans(state.platform),
      }),
      logs: createApiFixture<LogApi>(platformPeers.storedLogs(state.platform)),
      metrics: createApiFixture<MetricApi>(platformPeers.storedMetrics(state.platform)),
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async ({ organizationId }) => peoplePlan({ organizationId }) as never,
        getUsageLimits: async () => ({
          plan: "growth",
          limits: [
            { name: "traces_per_month", cap: 200_000, used: 199_000 },
            { name: "members", cap: null, used: null },
          ],
        }),
      }),
      evaluations: createApiFixture<EvaluationApi>({
        countEvaluatorOutcomes: async ({ projectIds }) =>
          projectIds.map((projectId) => ({
            projectId,
            evaluatorId: "monitor_1",
            evaluatorType: "langevals/llm_boolean",
            runs: 10,
            errors: 4,
            skipped: 1,
            errorsByCode: [{ code: "provider_rate_limited", count: 4 }],
            lastErrorAt: Date.parse("2026-11-02T08:00:00Z"),
          })),
        findLastEvaluations: modelRunPeers.lastEvaluations(state.modelRuns),
        ...platformPeers.evaluatorUsage(state.platform),
        ...platformPeers.typeRuns(state.platform),
        ...platformPeers.versionCoverage(state.platform),
        ...storedErrorPeer({ state: state.storedErrors, kind: "evaluation" }),
      }),
      automations: createApiFixture<AutomationApi>(platformPeers.automations(state.platform)),
      digest: digestStandIn({ calls: state.digestTests, audit: state.audit }),
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        ...platformPeers.piiOutcomes(state.platform),
        ...platformPeers.contentDrops(state.platform),
        ...privacyPeer({ state: state.privacy, audit: state.audit }),
      }),
      instantEvals: activityPeers.instantEvals(state.activityAsks),
      instantEvalJudge: createApiFixture<InstantEvalJudgeApi>({
        setMonthlyMaximum: async (input) => {
          state.judgeMaximums.push({ ...input, auditRowsBefore: state.audit.length });
          const { monthlyMaximumUsd } = input;
          return { monthlyMaximumUsd, spendNanoUsd: 2_000_000_000, isUsageBilled: false };
        },
      }),
      scenarios: activityPeers.scenarios({
        asks: state.activityAsks,
        ranIn: [ACME.id],
        storedErrors: storedErrorPeer({ state: state.storedErrors, kind: "scenario" }),
      }),
      experiments: experimentPeer(
        state.experiments,
        storedErrorPeer({ state: state.storedErrors, kind: "experiment" }),
      ),
      topics: topicPeer(state.topics),
      billing: billingPeer,
      evaluators: copy.evaluators,
      monitors: createApiFixture<MonitorApi>({
        getAllByIds: (input) => platformMonitors.getAllByIds(input),
        countByOwnModel: modelPeers.monitors,
        findEnabledOnModels: modelRunPeers.monitors(state.modelRuns),
        findPromptConditions: monitorPromptConditionsAfter,
        list: async (input) =>
          (state.platform.typeMonitors[input.projectId] as never) ?? copy.monitors.list(input),
        create: (input) => copy.monitors.create(input),
        findUnreadableQuerySettings: (input) => copy.monitors.findUnreadableQuerySettings(input),
      }),
      prompts: copy.prompts,
      workflows: createApiFixture<WorkflowApi>({
        countByModel: async (input) => {
          state.modelRuns.workflowAsks.push(input);
          return modelPeers.workflows(input);
        },
      }),
      datasets: copy.datasets,
      accountSuspensions: createApiFixture<AccountSuspensionApi>({
        previewSuspension: async (input) => (await accountSuspensions()).previewSuspension(input),
        findSuspensionBases: async (input) =>
          (await accountSuspensions()).findSuspensionBases(input),
        suspend: async (input) => {
          if (state.suspendRefused) throw new Error("account suspension store unavailable");
          return (await accountSuspensions()).suspend(input);
        },
      }),
    },
    now: () => state.at,
  });

  const operator = (userId: string) => ({ actor: { type: "user", id: userId } });
  const requesterSession = (requester: { requesterId: string; ownerUserId: string }) => ({
    kind: "requester" as const,
    ...requester,
    ipAddress: AGENT_IP,
    userAgent: "langwatch-cli",
  });

  app.connectRequestFacts({ recordRequestChanged: { send: stepRecorder(state) } });

  /** Olivia enrols an agent through the passkey ceremony; answers its key and session. */
  async function enrol({ userId = OLIVIA, name = "laptop agent" } = {}) {
    const options = await app.enrolOptions(operator(userId));
    const enrolled = await app.enrol({
      ...operator(userId),
      name,
      assertion: assertionOver({ challenge: options.challenge }),
    });
    return {
      ...enrolled,
      session: requesterSession({ requesterId: enrolled.requester.id, ownerUserId: userId }),
    };
  }

  /** Approves with a passkey over exactly the challenge the options offered. */
  async function approve({
    userId = OLIVIA,
    choice,
  }: {
    userId?: string;
    choice: StaffAccessApprovalChoice;
  }) {
    const options = await app.approvalOptions({ ...operator(userId), ...choice });
    return app.approve({
      ...operator(userId),
      ...choice,
      assertion: assertionOver({ challenge: options.challenge }),
    });
  }

  function advance({ minutes }: { minutes: number }) {
    state.at = state.at.add({ minutes });
  }

  /** Every suspension the module holds, newest first, as Ops lists them. */
  async function suspensions() {
    return (await (await accountSuspensions()).overview(operator(OLIVIA))).suspensions;
  }

  /** Takes the person's platform-operator grant away through authz. */
  const revokeOperator = (userId: string) => operators.revoke(userId);
  /** Gives the person the platform-operator grant through authz. */
  const grantOperator = (userId: string) => operators.grant(userId);

  return {
    app,
    state,
    repositories,
    copy,
    operator,
    enrol,
    approve,
    advance,
    requesterSession,
    accountSuspensions,
    suspensions,
    revokeOperator,
    grantOperator,
  };
}

/** A valid request body for the scopes given. */
export function requestBody({
  scopes,
  organization = ACME.slug,
  counterpartOrganization,
  reason = "fix ACME's broken evaluator",
  functions,
  subjectUserIds,
  bannedDomains,
  plusAddressDomains,
  plusAddressChange,
  leaseMinutes,
  featureFlagRule,
}: {
  scopes: StaffAccessScope[];
  organization?: string;
  counterpartOrganization?: string;
  reason?: string;
  functions?: string[];
  subjectUserIds?: string[];
  bannedDomains?: string[];
  plusAddressDomains?: string[];
  plusAddressChange?: "allow" | "remove";
  leaseMinutes?: number;
  featureFlagRule?: { flagKey: string; enabled: boolean; organizationIds: string[] };
}) {
  const metadataOnly =
    scopes.includes("org:metadata") &&
    !scopes.includes("org:content") &&
    !scopes.includes("org:support");
  const named = functions ?? (metadataOnly ? ["org.snapshot"] : []);
  return {
    ...(named.length > 0 ? { functions: named } : {}),
    scopes,
    ...(namesOrganization(scopes) ? { organization } : {}),
    ...(counterpartOrganization ? { counterpartOrganization } : {}),
    ...(subjectUserIds ? { subjectUserIds } : {}),
    ...(bannedDomains ? { bannedDomains } : {}),
    ...(plusAddressDomains ? { plusAddressDomains } : {}),
    ...(plusAddressChange ? { plusAddressChange } : {}),
    ...(leaseMinutes === undefined ? {} : { leaseMinutes }),
    ...(featureFlagRule ? { featureFlagRule } : {}),
    reason,
    codeChallenge: CHALLENGE,
    codeChallengeMethod: "S256" as const,
    machine: "olivia-macbook",
  };
}

/** Langy as staff access sees it: one conversation in ACME's project with two turns. */
export function langyStandIn(platform: PlatformPeerState = platformPeerState()) {
  return createApiFixture<LangyApi>({
    ...platformPeers.mirror(platform),
    findTurnOutcomeCounts: async ({ projectIds }): Promise<LangyTurnOutcomeCounts> => {
      platform.langyProjectAsks.push([...projectIds]);
      const counts: LangyTurnOutcomeCount[] = projectIds.includes(`${ACME.id}_project`)
        ? [
            {
              day: "2026-11-01",
              model: "openai/gpt-5.4-mini",
              turnState: "failed",
              failureCode: "langy_agent_errored",
              toolErrorsByTool: { "langwatch.trace": 2 },
              turns: 3,
              users: 2,
            },
            {
              day: "2026-11-01",
              model: "openai/gpt-5.4-mini",
              turnState: "completed",
              failureCode: null,
              toolErrorsByTool: {},
              turns: 9,
              users: 4,
            },
          ]
        : [];
      return { counts, truncated: false };
    },
    getTurnFacts: async ({ projectId, conversationId }) => {
      if (projectId !== `${ACME.id}_project` || conversationId !== "conv_acme") {
        throw new LangyConversationNotFoundError(conversationId);
      }
      return [
        {
          turnId: "turn_1",
          state: "completed",
          failureCode: null,
          createdAt: Date.parse("2026-11-01T09:00:00Z"),
          startedAt: Date.parse("2026-11-01T09:00:01Z"),
          endedAt: Date.parse("2026-11-01T09:00:30Z"),
          toolCalls: [
            {
              tool: "langwatch.dashboards",
              status: "succeeded",
              durationMs: 800,
              waitKind: null,
              targetKind: "dashboard",
              targetId: "dash_open",
            },
          ],
        },
        {
          turnId: "turn_2",
          state: "failed",
          failureCode: "langy_turn_timeout",
          createdAt: Date.parse("2026-11-01T09:05:00Z"),
          startedAt: Date.parse("2026-11-01T09:05:01Z"),
          endedAt: null,
          toolCalls: [
            {
              tool: "bash",
              status: "failed",
              durationMs: 120,
              waitKind: "permission",
              targetKind: null,
              targetId: null,
            },
          ],
        },
      ];
    },
  });
}

/** ACME's invitations for the people functions: pending, expired and held for a checkout. */
function peopleInviteFacts({ organizationId }: { organizationId: string }) {
  if (organizationId !== ACME.id) return [];
  const invite = ({
    inviteId,
    role = "MEMBER",
    status,
    viaCheckout = false,
    teamIds = ["team_acme"],
    createdAt,
    expiresAt,
  }: {
    inviteId: string;
    role?: "ADMIN" | "MEMBER";
    status: "PENDING" | "EXPIRED" | "PAYMENT_PENDING";
    viaCheckout?: boolean;
    teamIds?: string[];
    createdAt: string;
    expiresAt: string | null;
  }) => ({
    inviteId,
    role,
    status,
    billingOnly: false,
    viaCheckout,
    teamIds,
    requestedByUserId: "user_acme_olivia",
    acceptedByUserId: null,
    createdAt: Date.parse(createdAt),
    updatedAt: Date.parse(createdAt),
    expiresAt: expiresAt === null ? null : Date.parse(expiresAt),
  });
  return [
    invite({
      inviteId: "invite_pending",
      status: "PENDING",
      createdAt: "2026-11-01T10:00:00Z",
      expiresAt: "2026-11-03T10:00:00Z",
    }),
    invite({
      inviteId: "invite_expired",
      role: "ADMIN",
      status: "EXPIRED",
      teamIds: [],
      createdAt: "2026-10-01T10:00:00Z",
      expiresAt: "2026-10-03T10:00:00Z",
    }),
    invite({
      inviteId: "invite_checkout",
      status: "PAYMENT_PENDING",
      viaCheckout: true,
      createdAt: "2026-10-20T10:00:00Z",
      expiresAt: null,
    }),
  ];
}

/** ACME's members, one switched off and one with a role the reads do not know, with names. */
function peopleMembers({
  organizationId,
  offset = 0,
  limit = 50,
}: {
  organizationId: string;
  offset?: number;
  limit?: number;
}) {
  const at = Temporal.Instant.from("2026-02-01T00:00:00Z");
  const members =
    organizationId === ACME.id
      ? [
          { userId: "user_acme_olivia", role: "ADMIN", disabledAt: null },
          { userId: "user_acme_ben", role: "MEMBER", disabledAt: at },
          { userId: "user_acme_lee", role: "OWNER", disabledAt: null },
        ]
      : [{ userId: "user_globex_kim", role: "ADMIN", disabledAt: null }];
  const rows = members.map((member) => ({
    ...member,
    organizationId,
    createdAt: at,
    updatedAt: at,
    user: { id: member.userId, name: "Olivia Acme", email: `${member.userId}@acme.test` },
  }));
  return { members: rows.slice(offset, offset + limit) as never, totalCount: rows.length };
}

function peopleOrganizationIds({ userId, activeOnly }: { userId: string; activeOnly?: boolean }) {
  if (userId !== "user_acme_olivia") return [];
  return activeOnly ? [ACME.id] : [GLOBEX.id, ACME.id];
}

/** ACME over both caps, Globex at its cap, and an organization with nobody in it. */
function peopleSeats({ organizationId }: { organizationId: string }) {
  const seats: Record<string, { fullMembers: number; liteMembers: number; developers: number }> = {
    [ACME.id]: { fullMembers: 12, liteMembers: 3, developers: 4 },
    [GLOBEX.id]: { fullMembers: 2, liteMembers: 0, developers: 0 },
  };
  return seats[organizationId] ?? { fullMembers: 0, liteMembers: 0, developers: 0 };
}

function peopleSignInAccounts({ email }: { email: string }) {
  if (email !== "olivia@acme.test") return [];
  return [
    {
      userId: "user_acme_olivia",
      createdAt: Date.parse("2026-01-01T00:00:00Z"),
      lastSignInAt: Date.parse("2026-11-01T07:00:00Z"),
      methods: ["password" as const],
      twoStepEnabled: false,
      deactivated: false,
    },
  ];
}

/** The project owner's answers about a set of live projects. */
function pageProjectPeers(
  pageProjects: ReadonlyMap<string, readonly { id: string; slug: string }[]>,
): Pick<ProjectApi, "listByOrganization" | "listIdsByOrganization" | "listNamesByIds"> {
  const all = [...pageProjects.values()].flat();
  return {
    listByOrganization: async ({ organizationId, projectIds, page, limit }) => {
      const data = (pageProjects.get(organizationId) ?? []).filter(
        (project) => projectIds?.includes(project.id) ?? true,
      );
      return { data, pagination: { page, limit, total: data.length } } as never;
    },
    listIdsByOrganization: async ({ organizationId }) =>
      (pageProjects.get(organizationId) ?? []).map((project) => project.id),
    listNamesByIds: async ({ projectIds }) =>
      all.filter((project) => projectIds.includes(project.id)) as never,
  };
}

function peopleProfiles({ userIds }: { userIds: readonly string[] }) {
  return userIds.map((id) => ({
    id,
    name: "Olivia Acme",
    email: `${id}@acme.test`,
    lastLoginAt: id === "user_acme_olivia" ? new Date("2026-11-01T07:00:00Z") : null,
    deactivatedAt: id === "user_acme_lee" ? new Date("2026-06-01T00:00:00Z") : null,
  }));
}

/** ACME on a seat plan it went over; everybody else on Free with unlimited Lite seats. */
function peoplePlan({ organizationId }: { organizationId: string }) {
  if (organizationId !== ACME.id) {
    return {
      type: "FREE",
      free: true,
      maxMembers: 2,
      maxMembersLite: Number.MAX_SAFE_INTEGER,
      overPlan: null,
    };
  }
  return {
    type: "GROWTH_SEAT_EUR_MONTHLY",
    free: false,
    maxMembers: 10,
    maxMembersLite: 2,
    overPlan: { sinceMs: Date.parse("2026-10-15T00:00:00Z"), members: 12, maxMembers: 10 },
  };
}

/** The user module as staff access reads it: fixture people, and the lease's new accounts. */
function usersOver(state: {
  usersRefused: boolean;
  withoutEmail: ReadonlySet<string>;
  lease: LeasePeerState;
  notificationChoicesRefused: boolean;
  notificationChoices: ReadonlyMap<string, "enabled" | "declined">;
}): UserApi {
  return createApiFixture<UserApi>({
    findSignInAccounts: async ({ email }) => peopleSignInAccounts({ email }),
    getProfiles: async ({ userIds }) => peopleProfiles({ userIds }) as never,
    getNotificationPreference: notificationChoiceReader(state),
    findById: async ({ id }) => {
      if (state.usersRefused) throw new Error("user store unavailable");
      const signup = state.lease.signups.get(id);
      return {
        id,
        name: id === OLIVIA ? "Olivia" : "Pedro",
        email: state.withoutEmail.has(id) ? null : (signup?.email ?? `${id}@langwatch.test`),
        createdAt: toDate(signup?.createdAt ?? ESTABLISHED_AT),
        deactivatedAt: null,
      } as never;
    },
    findCreatedSince: async ({ since, limit }) =>
      leaseSignups(state.lease)
        .filter(({ createdAt }) => createdAt.getTime() >= since)
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit) as never,
    findAccountsOnDomain: async ({ domain, limit }) =>
      leaseSignups(state.lease)
        .filter(({ email }) => email.endsWith(`@${domain}`) || email.endsWith(`.${domain}`))
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map(({ id, createdAt }) => ({ id, createdAt })),
  });
}

/** Accounts created before any lease window: every operator and fixture person by default. */
const ESTABLISHED_AT = Temporal.Instant.from("2026-01-01T00:00:00Z");
const OWN_ORGANIZATION_PREFIX = "org_own_";

export type LeasePeerState = {
  /** New accounts by user id, each the one member of `org_own_<id>` unless told otherwise. */
  signups: Map<string, { email: string; createdAt: Instant }>;
  otherMembers: Map<string, number>;
  pendingInvites: Map<string, number>;
  invitedEmails: Set<string>;
  /** Subscriptions per organization; an organization not named has none. */
  subscriptions: Map<string, number>;
  billingRefused: boolean;
};

function leasePeerState(): LeasePeerState {
  return {
    signups: new Map(),
    otherMembers: new Map(),
    pendingInvites: new Map(),
    invitedEmails: new Set(),
    subscriptions: new Map(),
    billingRefused: false,
  };
}

function isOwnOrganization(organizationId: string): boolean {
  return organizationId.startsWith(OWN_ORGANIZATION_PREFIX);
}

function leaseSignups(lease: LeasePeerState) {
  return [...lease.signups].map(([id, { email, createdAt }]) => ({
    id,
    email,
    createdAt: toDate(createdAt),
  }));
}

function leaseMembers({
  lease,
  organizationId,
}: {
  lease: LeasePeerState;
  organizationId: string;
}) {
  return { members: [] as never, totalCount: 1 + (lease.otherMembers.get(organizationId) ?? 0) };
}

function leaseInviteFacts({
  lease,
  organizationId,
}: {
  lease: LeasePeerState;
  organizationId: string;
}) {
  return Array.from({ length: lease.pendingInvites.get(organizationId) ?? 0 }, (_, index) => ({
    inviteId: `invite_${organizationId}_${index}`,
    role: "MEMBER" as const,
    status: "PENDING" as const,
    billingOnly: false,
    viaCheckout: false,
    teamIds: [],
    requestedByUserId: null,
    acceptedByUserId: null,
    createdAt: 0,
    updatedAt: 0,
    expiresAt: null,
  }));
}

/** Billing as given, answering the lease's own organizations from the lease state. */
function leaseBilling({
  billing,
  lease,
  platform,
}: {
  billing: BillingApi;
  lease: LeasePeerState;
  platform: PlatformPeerState;
}): BillingApi {
  const creditPayers = platformPeers.creditPayers(platform);
  return new Proxy(billing, {
    get: (target, property, receiver) => {
      if (property === "getCreditPayer") return creditPayers.getCreditPayer;
      if (property !== "getOrganizationBillingFacts")
        return Reflect.get(target, property, receiver);
      return async ({ organizationId }: { organizationId: string }) => {
        if (!isOwnOrganization(organizationId))
          return target.getOrganizationBillingFacts({ organizationId });
        if (lease.billingRefused) throw new Error("billing unavailable");
        const count = lease.subscriptions.get(organizationId) ?? 0;
        return {
          organizationId,
          pricingModel: "none",
          current: null,
          subscriptionsByState: count > 0 ? [{ state: "cancelled", count }] : [],
          lastCancelledAt: null,
          overPlanSince: null,
        };
      };
    },
  });
}

type StaffAccessOpsSession = Extract<StaffAccessDoorSession, { kind: "ops" }>;

/** The code a promise rejects with, for asserting on codes rather than prose. */
export async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

/** The digest module as staff access sees it: it refuses anyone who is not a member. */
function digestStandIn({
  calls,
  audit,
}: {
  calls: (DigestMemberTestsInput & { auditRowsBefore: number })[];
  audit: readonly unknown[];
}): DigestApi {
  return createApiFixture<DigestApi>({
    sendMemberTests: async (input) => {
      calls.push({ ...input, auditRowsBefore: audit.length });
      if ("userId" in input.member && input.member.userId === DIGEST_STRANGER) {
        throw new DigestMemberNotFoundError(input.member.userId);
      }
      return {
        userId: "userId" in input.member ? input.member.userId : DIGEST_MEMBER,
        tests: input.templates.map((template) => ({
          template,
          outcome: "sent" as const,
          templateId:
            template === "stats" ? ("digest-traces-week" as const) : ("digest-week" as const),
        })),
      };
    },
  });
}

/** An agent's request for `functions`, approved and redeemed, as the door identifies its token. */
export async function redeemedSession({
  world,
  scopes,
  functions,
  organization,
  typedOrganizationName,
}: {
  world: StaffAccessWorld;
  scopes: Parameters<typeof requestBody>[0]["scopes"];
  functions: string[];
  /** The organization's slug; ACME's by default. */
  organization?: string;
  /** What the operator types to approve a support or content request. */
  typedOrganizationName?: string;
}): Promise<StaffAccessOpsSession> {
  const agent = await world.enrol();
  const { requestId } = await world.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes,
      functions,
      ...(organization === undefined ? {} : { organization }),
    }),
  });
  await world.approve({
    choice: {
      requestId,
      spendApproved: false,
      ...(typedOrganizationName === undefined ? {} : { typedOrganizationName }),
    },
  });
  const answer = await world.app.redeem({
    session: agent.session,
    requestId,
    codeVerifier: VERIFIER,
  });
  const request = new Request("https://app.langwatch.test/api/staff-access/functions", {
    headers: { authorization: `Bearer ${answer.opsToken ?? ""}`, "user-agent": "langwatch-cli" },
  });
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: AGENT_IP });
  const identified = await Promise.resolve(world.app.staffAccessDoor.identify?.({ request }));
  return identified?.session as StaffAccessOpsSession;
}

/** A flag read: the world's one switch, unless the flag is turned off for the project read. */
function flagReadOf({
  state,
  key,
  target,
}: {
  state: {
    flag: boolean;
    projectFlagsOff: ReadonlySet<string>;
    systemFlags: ReadonlyMap<string, boolean>;
  };
  key: string;
  target: FeatureFlagTarget;
}): boolean {
  if (target.kind === "system") return state.systemFlags.get(key) ?? state.flag;
  if (target.kind !== "project") return state.flag;
  return state.projectFlagsOff.has(`${key}/${target.projectId}`) ? false : state.flag;
}

/** The choices the world holds, refused while its user store is down. */
function notificationChoiceReader(state: {
  notificationChoicesRefused: boolean;
  notificationChoices: ReadonlyMap<string, "enabled" | "declined">;
}): UserApi["getNotificationPreference"] {
  return async ({ id, topic }) => {
    if (state.notificationChoicesRefused) throw new Error("user store unavailable");
    return { topic, choice: state.notificationChoices.get(id) ?? null };
  };
}

/** Records what would be pushed, refused while its push queue is down. */
function pushRecorder(state: {
  pushRefused: boolean;
  pushes: RequestWebPushDeliveryCommand[];
}): NotificationService["requestWebPushDelivery"] {
  return async (command) => {
    if (state.pushRefused) throw new Error("push queue unavailable");
    state.pushes.push(command);
    return { queued: 1 };
  };
}

/** Records each step of a request, refused while its command queue is down. */
function stepRecorder(state: {
  stepsRefused: boolean;
  steps: RecordStaffAccessRequestChangedCommandData[];
}): StaffAccessRequestSenders["recordRequestChanged"]["send"] {
  return async (command) => {
    if (state.stepsRefused) throw new Error("command queue unavailable");
    state.steps.push(command);
  };
}

/** The ids after `input.after`, at most `input.limit`, as `listAllIds` pages them. */
function organizationIdPage({
  ids,
  input = {},
}: {
  ids: string[];
  input?: OrganizationIdPageInput;
}): OrganizationIdPage {
  const rest = ids.filter((id) => input.after === undefined || id > input.after);
  const page = input.limit === undefined ? rest : rest.slice(0, input.limit);
  return { ids: page, next: page.length < rest.length ? (page.at(-1) ?? null) : null };
}
