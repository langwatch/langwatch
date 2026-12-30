/**
 * Insight installed the way a process installs it, over the memory tier: the real module and
 * its real pipeline on an in-memory event store, so a write is folded before the next read.
 */

import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuditLogApi, RecordAuditLogCommand } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DashboardApi } from "@langwatch/dashboard-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type FileInsightInput,
  INSIGHT_ACTIONS_FLAG,
  INSIGHT_AGGREGATE_TYPE,
  INSIGHT_DAILY_RUN_TURN_WAIT_MS,
  INSIGHT_PIPELINE_NAME,
  InsightApi,
  type InsightActedEventData,
  type InsightFiledEventData,
} from "@langwatch/insight-contract";
import { generate, KSUID_RESOURCES } from "@langwatch/ksuid";
import type { LangyApi } from "@langwatch/langy-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { notificationsOverMemory } from "@langwatch/notification-process/testing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import { insightProcessModule } from "../../insight.module.ts";

export const PROJECT = "project-1";
export const OTHER_PROJECT = "project-2";

/** A filing with everything the form requires; a test overrides what it is about. */
export function filing(overrides: Partial<FileInsightInput> = {}): FileInsightInput {
  return {
    projectId: PROJECT,
    title: "Checkout errors doubled",
    body: "Checkout errors doubled overnight.",
    tone: "bad",
    validDays: 7,
    ...overrides,
  };
}

/** The peers a daily run asks. The inbox calls none, so each defaults to one that throws. */
export type InsightRunPeers = Readonly<{
  project?: Partial<ProjectApi>;
  user?: UserApi;
  authz?: AuthzApi;
  dashboard?: DashboardApi;
  langy?: LangyApi;
  analytics?: AnalyticsApi;
  /** Left out, the installation sends no email, so no run asks who confirmed (ADR-220). */
  organization?: OrganizationApi;
  notification?: NotificationService;
}>;

export async function installInsight({
  isEnabled = true,
  isActionsEnabled = true,
  peers = {},
}: {
  /** A function is asked on every check, so a test can turn the flag off between two acts. */
  isEnabled?: boolean | (() => boolean);
  /** `release_insight_actions`, asked only when `release_insights` is on; a function as above. */
  isActionsEnabled?: boolean | (() => boolean);
  peers?: InsightRunPeers;
} = {}) {
  const eventStore = EventStoreMemory.createForTesting();
  const processStore = InMemoryProcessStore.createForTesting();
  const eventing = new EventSourcing({ eventStore, processStore });
  /** The projects the release gate was asked about: empty while no handler has run. */
  const gateAsks: string[] = [];
  /** Every line written to the audit log, oldest first; a key written twice is one line. */
  const auditLines: RecordAuditLogCommand[] = [];
  const notification =
    peers.notification ?? (await notificationsOverMemory({ sendsEmail: false })).notifications;
  const runtime = await createApp({ role: "worker" })
    .withModules([insightProcessModule])
    .withStores(memoryStores())
    .withConfig({ insight: { dailyRunTurnWaitMs: INSIGHT_DAILY_RUN_TURN_WAIT_MS } })
    .withEventing(eventing)
    .provide({
      "feature-flag": createApiFixture<FeatureFlagApi>({
        isEnabled: async (flag) => {
          if (flag === INSIGHT_ACTIONS_FLAG) {
            return typeof isActionsEnabled === "function" ? isActionsEnabled() : isActionsEnabled;
          }
          return typeof isEnabled === "function" ? isEnabled() : isEnabled;
        },
      }),
      project: createApiFixture<ProjectApi>({
        getOrganizationId: async (projectId) => {
          gateAsks.push(projectId);
          return "organization-1";
        },
        ...peers.project,
      }),
      user: peers.user ?? createApiFixture<UserApi>(),
      authz: peers.authz ?? createApiFixture<AuthzApi>(),
      dashboard: peers.dashboard ?? createApiFixture<DashboardApi>(),
      langy: peers.langy ?? createApiFixture<LangyApi>(),
      analytics: peers.analytics ?? createApiFixture<AnalyticsApi>(),
      organization: peers.organization ?? createApiFixture<OrganizationApi>(),
      notification,
      "data-retention": createApiFixture<DataRetentionApi>({
        getResolvedForProject: async () => ({ traces: 91, scenarios: 91, experiments: 91 }),
      }),
      "audit-log": createApiFixture<AuditLogApi>({
        record: async (line) => {
          const known = auditLines.some((held) => held.idempotencyKey === line.idempotencyKey);
          if (!known) auditLines.push(line);
          return { id: `audit-${auditLines.length}`, occurredAt: 0 };
        },
      }),
    })
    .boot();

  return {
    app: runtime.service(InsightApi),
    eventing,
    eventStore,
    processStore,
    gateAsks,
    auditLines,
    /**
     * Files an insight the way the scheduled run will: through the pipeline's own command,
     * for a named owner, or the team's with none, and with no person who saved it.
     */
    fileByRun: async ({
      ownerUserId,
      projectId = PROJECT,
      ...card
    }: { ownerUserId: string | null; projectId?: string } & Partial<
      Pick<
        InsightFiledEventData,
        "actions" | "draft" | "source" | "board" | "audience" | "turnSource"
      >
    >): Promise<string> => {
      const { fileInsight } = eventing.getPipeline(INSIGHT_PIPELINE_NAME).commands;
      if (!fileInsight) throw new Error("The insight pipeline registered no fileInsight command");
      const { projectId: _projectId, ...filed } = filing();
      const data: InsightFiledEventData = {
        ...filed,
        insightId: generate(KSUID_RESOURCES.INSIGHT).toString(),
        topic: null,
        lwql: null,
        replay: null,
        source: null,
        board: null,
        filedVia: "run",
        audience: "person",
        ownerUserId,
        filedByUserId: null,
        findingKey: null,
        actions: [],
        draft: null,
        turnSource: null,
        ...card,
      };
      await fileInsight.send({
        tenantId: projectId,
        occurredAt: nowInstant().epochMilliseconds,
        ...data,
      });
      return data.insightId;
    },
    /** A member's press or comment on a card, recorded as the pipeline's own command does. */
    actOn: async ({
      projectId = PROJECT,
      ...acted
    }: { projectId?: string } & InsightActedEventData): Promise<void> => {
      const { actOnInsight } = eventing.getPipeline(INSIGHT_PIPELINE_NAME).commands;
      if (!actOnInsight) throw new Error("The insight pipeline registered no actOnInsight command");
      await actOnInsight.send({
        tenantId: projectId,
        occurredAt: nowInstant().epochMilliseconds,
        ...acted,
      });
    },
    /** The types of the events one insight's stream holds, oldest first. */
    eventTypesOf: async ({ projectId, insightId }: { projectId: string; insightId: string }) => {
      const events = await eventStore.getEvents({
        aggregateId: insightId,
        aggregateType: INSIGHT_AGGREGATE_TYPE,
        context: { tenantId: createTenantId(projectId) },
      });
      return events.map((event) => event.type);
    },
    stop: () => runtime.stop(),
  };
}

export type InstalledInsight = Awaited<ReturnType<typeof installInsight>>;
