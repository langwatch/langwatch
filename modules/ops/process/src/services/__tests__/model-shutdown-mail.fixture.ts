/**
 * ACME as the daily run sees it: one online evaluation on the model that shuts down, two admins,
 * the release flag on, and a mail gateway that keeps what it was given. Each peer answers for its
 * own facts and is replaced by the test that asks about it.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluationApi, EvaluatorOutcomeCount } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import {
  type ModelProviderApi,
  type ModelProviderExecution,
  modelsShutDownWithin,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorModelRun } from "@langwatch/monitor-contract";
import type {
  Notification,
  NotificationService as NotificationApi,
  SendEmailCommand,
} from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi, UserFullProfile } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import {
  MODEL_SHUTDOWN_MAIL_FLAG,
  ModelShutdownMailService,
} from "../model-shutdown-mail.service.ts";
import {
  type ModelShutdownUsePeers,
  ModelShutdownUseService,
} from "../model-shutdown-use.service.ts";

export const SHUTDOWN_DAY = "2027-01-14";

/** The models the catalogue announces for a day; their names are not spelled out here. */
export const modelsStoppingOn = (day: string): string[] =>
  modelsShutDownWithin({ days: 0, today: day })
    .filter(({ date, modelId }) => date === day && !modelId.includes(":"))
    .map(({ modelId }) => modelId);

/** An OpenAI model of that day, and another one of the same day. */
export const [STOPPING_MODEL = "none", OTHER_STOPPING_MODEL = "none"] =
  modelsStoppingOn(SHUTDOWN_DAY);

export function projectOf(overrides: Partial<ProjectIdentity> = {}): ProjectIdentity {
  return {
    id: "project_support",
    name: "Support agent",
    slug: "support-agent",
    teamId: "team_acme",
    organizationId: "organization_acme",
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
    ...overrides,
  };
}

export function monitorOn(overrides: Partial<MonitorModelRun> = {}): MonitorModelRun {
  return {
    monitorId: "monitor_relevancy",
    name: "Answer relevancy",
    hasQuery: false,
    projectId: "project_support",
    evaluatorId: null,
    evaluatorLabel: null,
    isGuardrail: false,
    isOnOwnSettings: true,
    ownModels: [STOPPING_MODEL],
    ...overrides,
  };
}

export function ranOf(evaluatorId: string): EvaluatorOutcomeCount {
  return {
    projectId: "project_support",
    evaluatorId,
    evaluatorType: "langevals/llm_judge",
    runs: 4,
    errors: 0,
    skipped: 0,
    errorsByCode: [],
    lastErrorAt: null,
  };
}

export function adminOf(id: string, overrides: Partial<UserFullProfile> = {}): UserFullProfile {
  const at = new Date("2026-01-01T00:00:00Z");
  return {
    id,
    name: id,
    email: `${id}@acme.test`,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: at,
    updatedAt: at,
    lastLoginAt: null,
    deactivatedAt: null,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
    ...overrides,
  };
}

/** ACME's OpenAI row, called at OpenAI's own API unless the test says otherwise. */
export function providerRow(
  overrides: Partial<ModelProviderExecution> = {},
): ModelProviderExecution {
  const at = new Date("2026-01-01T00:00:00Z");
  return {
    id: "provider_openai",
    organizationId: "organization_acme",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: [],
    customKeys: null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: at,
    updatedAt: at,
    models: null,
    embeddingsModels: null,
    isSystem: false,
    embeddingsUnsupported: false,
    ...overrides,
  };
}

/** A gateway whose working virtual keys run the guardrails on these evaluators. */
export const gatewayRunning = (...evaluatorIds: string[]) =>
  createApiFixture<GatewayApi>({
    findAttachedGuardrails: async (asked) =>
      evaluatorIds
        .filter((id) => asked.evaluatorIds.includes(id))
        .map((evaluatorId) => ({
          projectId: "project_support",
          evaluatorId,
          evaluatorLabel: null,
          usesMonitor: true,
        })),
  });

/** The uses service over peers that know only the online evaluation of ACME. */
export function usesOver({
  projects = [projectOf()],
  peers = {},
  logger,
}: {
  projects?: readonly ProjectIdentity[];
  peers?: Partial<ModelShutdownUsePeers>;
  logger?: Parameters<typeof ModelShutdownUseService.create>[1];
}): ModelShutdownUseService {
  const all: ModelShutdownUsePeers = {
    gateway: gatewayRunning(),
    monitors: createApiFixture<MonitorApi>({
      findEnabledOnModels: async () => [monitorOn()],
      list: async () => [],
    }),
    evaluators: evaluatorsWith(),
    workflows: createApiFixture<WorkflowApi>({ findOnModels: async () => [] }),
    prompts: createApiFixture<PromptApi>({ findOnModels: async () => [] }),
    modelProviders: modelProvidersWith(),
    topics: createApiFixture<TopicApi>(),
    evaluations: createApiFixture<EvaluationApi>({ countEvaluatorOutcomes: async () => [] }),
    traces: createApiFixture<TraceApi>({ findUsedPromptIds: async () => [] }),
    projects: createApiFixture<ProjectApi>({
      findLiveNonGovernanceIdsByOrganization: async ({ organizationId }) =>
        projects.filter((each) => each.organizationId === organizationId).map(({ id }) => id),
      listNamesByIds: async ({ projectIds }) =>
        projects.filter(({ id }) => projectIds.includes(id)),
    }),
    ...peers,
  };
  return ModelShutdownUseService.create(all, logger);
}

export const evaluatorsWith = (overrides: Partial<EvaluatorApi> = {}) =>
  createApiFixture<EvaluatorApi>({
    findModelUses: async () => [],
    findPinnedWorkflowVersionIds: async () => [],
    ...overrides,
  });

export const modelProvidersWith = (overrides: Partial<ModelProviderApi> = {}) =>
  createApiFixture<ModelProviderApi>({
    countDefaultsByModel: async () => [],
    getExecutionProviders: async () => ({ openai: providerRow() }),
    ...overrides,
  });

/** The mail service with everything it sent and recorded kept for the test to read. */
export function mailWorld({
  uses = usesOver({}),
  admins = [adminOf("ada"), adminOf("grace")],
  hasGateway = true,
  isReleased = true,
  publicBaseUrl = "https://app.acme.test/",
  sendEmail = async () => {},
}: {
  uses?: ModelShutdownUseService;
  admins?: readonly UserFullProfile[];
  hasGateway?: boolean;
  /** Whether the release flag is on, for everyone or for the organizations named. */
  isReleased?: boolean | readonly string[];
  /** Empty for a deployment without a public address. */
  publicBaseUrl?: string;
  sendEmail?: () => Promise<void>;
} = {}) {
  const sent: SendEmailCommand[] = [];
  const recorded: Notification[] = [];
  const { logger, lines } = createTestLogger();
  const clock = { now: "2026-12-31T09:00:00Z" };
  const service = ModelShutdownMailService.create({
    uses,
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flag, target) => {
        if (flag !== MODEL_SHUTDOWN_MAIL_FLAG || target.kind !== "organization") return false;
        return typeof isReleased === "boolean"
          ? isReleased
          : isReleased.includes(target.organizationId);
      },
    }),
    organizations: createApiFixture<OrganizationApi>({
      getProvisioningSummary: async (id) => ({
        id,
        name: "ACME",
        slug: "acme",
        createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
      }),
    }),
    administrators: createApiFixture<AuthzApi>({
      findActiveOrganizationAdministrators: async () => admins.map(({ id }) => id),
    }),
    users: createApiFixture<UserApi>({ getProfiles: async () => [...admins] }),
    notifications: createApiFixture<NotificationApi>({
      getMailDelivery: async () => ({
        smtpConfigured: false,
        smtpSendsCredentials: false,
        misconfigured: false,
        ...(hasGateway ? { provider: "ses" } : {}),
      }),
      listRecentByOrganization: async ({ organizationId, since }) =>
        recorded.filter((row) => row.organizationId === organizationId && row.sentAt >= since),
      create: async ({ organizationId, metadata, sentAt }) => {
        const row = {
          id: `notification_${recorded.length}`,
          organizationId,
          projectId: null,
          metadata,
          createdAt: sentAt,
          updatedAt: sentAt,
          sentAt,
        };
        recorded.push(row);
        return row;
      },
      sendEmail: async (email) => {
        await sendEmail();
        sent.push(email);
      },
    }),
    renderer: ReactEmailMailRenderer.create(),
    publicBaseUrl: publicBaseUrl || undefined,
    now: () => Temporal.Instant.from(clock.now),
    logger,
  });
  const runOn = async (day: string) => {
    clock.now = `${day}T09:00:00Z`;
    await service.sendDue();
  };
  /** The line of an organization the run could not read, so "no email" is never a hidden error. */
  const findSkipped = () => lines.findLine("warn", "skipped an organization");
  const findUnsent = () => lines.findLine("error", "were not emailed");
  /** What staff access reads on the day of the first email, without a run. */
  const preview = async (input: { shutdownDate: string }) => {
    const { organizationIds } = await service.findOrganizations(input);
    return service.findRecipients({ ...input, organizationIds });
  };
  return { sent, recorded, runOn, preview, findSkipped, findUnsent };
}
