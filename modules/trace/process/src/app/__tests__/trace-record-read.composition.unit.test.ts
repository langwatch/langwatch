/**
 * The full-record read a background settlement asks of TraceApi, as the
 * process composes it: this process's ClickHouse, the plan's visibility
 * window and the project's privacy policy.
 * @see specs/automations/worker-automation-settlement-conversion.feature
 */
import { AuthzApi } from "@langwatch/authz-contract";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  resolveAudience,
} from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { mapTraceToDatasetEntry } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { CLOUD_FREE_LICENSING_PLAN } from "@langwatch/plans";
import { LocalFeatureApis } from "@langwatch/process";
import type { ProjectApi, ProjectWithTeam } from "@langwatch/project-contract";
import { ShareApi } from "@langwatch/share-contract";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { traceSchema } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { fakeTraceProcessingCommands } from "../../__tests__/support/trace-processing-commands.fake.ts";
import { S3TraceLegacySpoolChannel } from "../../channels/s3/s3.trace-legacy-spool.channel.ts";
import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { fencedOver } from "../../features/legacy/repositories/clickhouse/__tests__/support/legacy-trace-mapping.support.ts";
import { TraceLegacyReadClickHouseRepository } from "../../features/legacy/repositories/clickhouse/trace-legacy-read.repository.ts";
import { TraceBlobStoreService } from "../../features/media/services/trace-blob-store.service.ts";
import { traceSummaryRow } from "../../repositories/clickhouse/__tests__/support/trace-summary-row.support.ts";
import type {
  TraceClickHouseClient,
  TraceClickHouseResolver,
} from "../../repositories/clickhouse/clickhouse.trace-member-client.repository.ts";
import { MemoryTraceSpanDedupRepository } from "../../repositories/memory/memory.trace-span-dedup.repository.ts";
import { MemoryTraceRepositories } from "../../repositories/memory/memory.trace.repositories.ts";
import { TraceModule } from "../trace.app.ts";
import { braidTwins } from "./support/trace-app.harness.ts";

const PROJECT = "project-1";
const ORGANIZATION = "organization-1";
const TRACE = "trace-1";
const DAY_MS = 24 * 60 * 60 * 1000;
const LONG_INPUT = "the settled trace's captured input, ".repeat(20);

type Query = { tenantId: string; query: string; params: Record<string, unknown> };

/** A statement bound to PROJECT: by its own tenant param, or by the proof's fence. */
const readsProject = (params: Record<string, unknown>) =>
  params.tenantId === PROJECT ||
  (Array.isArray(params.tenantScope_own) && params.tenantScope_own.every((id) => id === PROJECT));

/** A ClickHouse that holds one trace for PROJECT, started `ageDays` ago. */
function clickHouseHolding({
  ageDays,
  asked,
  spanRows = [],
}: {
  ageDays: number;
  asked: Query[];
  spanRows?: Record<string, unknown>[];
}) {
  const startedAt = Date.now() - ageDays * DAY_MS;
  const resolve: TraceClickHouseResolver = async (tenantId): Promise<TraceClickHouseClient> => ({
    query: async ({ query, query_params = {} }) => {
      asked.push({ tenantId, query, params: query_params });
      const held = readsProject(query_params);
      if (held && /SpanAttributes/.test(query)) return { json: async () => spanRows };
      if (held && query.includes("trace_summaries")) {
        return {
          json: async () => [
            traceSummaryRow({
              ts_TraceId: TRACE,
              ts_ComputedInput: JSON.stringify({ type: "text", value: LONG_INPUT }),
              ts_OccurredAt: String(startedAt),
              ts_CreatedAt: String(startedAt),
              ts_UpdatedAt: String(startedAt),
            }),
          ],
        };
      }
      return { json: async () => [] };
    },
  });
  return resolve;
}

/** The stored span a tracked event is recorded as. */
const FEEDBACK_SPAN_ROW = {
  SpanId: "span-1",
  TraceId: TRACE,
  TenantId: PROJECT,
  ParentSpanId: null,
  ParentTraceId: null,
  ParentIsRemote: null,
  Sampled: true,
  StartTimeMs: 1_000,
  EndTime: 1_100,
  DurationMs: 100,
  SpanName: "order_feedback",
  SpanKind: 1,
  ResourceAttributes: {},
  SpanAttributes: {
    "event.type": "order_feedback",
    "event.metrics.score": "4",
    "event.metrics.vote": "1",
    "event.details.feedback": "arrived late",
    "event.details.team": "north",
  },
  StatusCode: 1,
  StatusMessage: "",
  ScopeName: "test",
  ScopeVersion: "1.0",
  Events_Timestamp: [],
  Events_Name: [],
  Events_Attributes: [],
  Links_TraceId: [],
  Links_SpanId: [],
  Links_Attributes: [],
};

const project = (organizationId: string): ProjectWithTeam =>
  createApiFixture<ProjectWithTeam>({
    id: PROJECT,
    team: createApiFixture<NonNullable<ProjectWithTeam["team"]>>({ organizationId }),
  });

function compose({
  resolve,
  plans,
  dataPrivacy = createApiFixture<DataPrivacyApi>({
    getResolvedForProjects: async () => PLATFORM_DEFAULT_DATA_PRIVACY,
  }),
  askedOrganizations = [],
}: {
  resolve: TraceClickHouseResolver;
  plans: EntitlementApi;
  dataPrivacy?: DataPrivacyApi;
  askedOrganizations?: string[];
}) {
  const apis = new LocalFeatureApis();
  for (const token of [AuthzApi, DataRetentionApi, ModelProviderApi, ShareApi]) {
    apis.declare(token);
  }
  const refuse = () => Promise.reject(new Error("no datastore in this test"));
  const projects = createApiFixture<ProjectApi>({
    findWithTeam: async () => project(ORGANIZATION),
  });
  const countingPlans = createApiFixture<EntitlementApi>({
    getActivePlan: (input) => {
      askedOrganizations.push(input.organizationId);
      return plans.getActivePlan(input);
    },
  });

  const deps = TraceModule.composeDependencies({
    ...braidTwins(),
    repositories: {
      ...MemoryTraceRepositories.create(),
      legacyRead: TraceLegacyReadClickHouseRepository.create({
        resolveClickHouseClient: resolve,
        clickhouse: fencedOver(resolve),
      }),
    },
    resolveClickHouseClient: resolve,
    storedObjects: createApiFixture<StoredObjectApi>(),
    canonicalisation: TraceCanonicalisationService.create(),
    blobStore: TraceBlobStoreService.create({
      legacySpool: S3TraceLegacySpoolChannel.create({ resolveS3Client: refuse }),
    }),
    dedup: MemoryTraceSpanDedupRepository.create(),
    commands: fakeTraceProcessingCommands(),
    broadcast: {
      getTenantEmitter: () => {
        throw new Error("no broadcast fabric in this test");
      },
      cleanupTenantEmitter: () => undefined,
    },
    tenantBroadcast: { publishProjectEvent: async () => {} },
    protections: {
      authz: createApiFixture<AuthzApi>({
        authorizeInternal: async ({ projectId }) => ownProof({ projectId }),
      }),
      projects,
      plans: countingPlans,
      dataPrivacy,
      fallbackVisibilityDays: 14,
    },
    dataRetention: apis.reference(DataRetentionApi),
    modelProviders: apis.reference(ModelProviderApi),
    projects,
    share: apis.reference(ShareApi),
    requestBounds: countingPlans,
    exportBounds: null,
  });
  const tree = deps.traces.tree;
  if (!tree) throw new Error("fixture: this composition carries no tree read");
  return tree;
}

const planWithWindow = (visibilityDays: number | null) =>
  createApiFixture<EntitlementApi>({
    getActivePlan: async () => ({ ...CLOUD_FREE_LICENSING_PLAN, visibilityDays }),
  });

const inputOf = (record: { input?: { value?: unknown } | null }) => record.input?.value;

describe("given a process that composed its own ClickHouse", () => {
  /** @scenario "The worker reads a settled trace's full record for itself" */
  it("reads the record from this process's ClickHouse, scoped to the project", async () => {
    const asked: Query[] = [];
    const tree = compose({
      resolve: clickHouseHolding({ ageDays: 1, asked }),
      plans: planWithWindow(null),
    });

    const record = await tree.getById({ projectId: PROJECT, traceId: TRACE });

    expect(record.trace_id).toBe(TRACE);
    expect(inputOf(record)).toBe(LONG_INPUT);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => q.tenantId === PROJECT && readsProject(q.params))).toBe(true);

    await expect(
      tree.getById({ projectId: "project-elsewhere", traceId: TRACE }),
    ).rejects.toMatchObject({ name: "TraceNotFoundError" });

    const unresolvedPolicy = compose({
      resolve: clickHouseHolding({ ageDays: 1, asked: [] }),
      plans: planWithWindow(null),
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProjects: () => Promise.reject(new Error("policy store down")),
      }),
    });
    const hidden = await unresolvedPolicy.getById({ projectId: PROJECT, traceId: TRACE });
    expect(inputOf(hidden)).not.toBe(LONG_INPUT);
  });

  /** @scenario "Content older than the plan's window is teased in this process too" */
  it("teases content older than the plan's window and reads it whole without one", async () => {
    const askedOrganizations: string[] = [];
    const windowed = compose({
      resolve: clickHouseHolding({ ageDays: 30, asked: [] }),
      plans: planWithWindow(14),
      askedOrganizations,
    });
    const teased = await windowed.getById({ projectId: PROJECT, traceId: TRACE });
    expect(teased.redacted_by_visibility_window).toBe(true);
    expect(String(inputOf(teased)).length).toBeLessThan(LONG_INPUT.length);
    expect(askedOrganizations).toEqual([ORGANIZATION]);

    const unbounded = compose({
      resolve: clickHouseHolding({ ageDays: 30, asked: [] }),
      plans: planWithWindow(null),
    });
    const whole = await unbounded.getById({ projectId: PROJECT, traceId: TRACE });
    expect(whole.redacted_by_visibility_window).not.toBe(true);
    expect(inputOf(whole)).toBe(LONG_INPUT);

    const unresolvedPlan = compose({
      resolve: clickHouseHolding({ ageDays: 30, asked: [] }),
      plans: createApiFixture<EntitlementApi>({
        getActivePlan: () => Promise.reject(new Error("billing down")),
      }),
    });
    const fallback = await unresolvedPlan.getById({ projectId: PROJECT, traceId: TRACE });
    expect(fallback.redacted_by_visibility_window).toBe(true);
  });
});

/** The dataset row an automation writes of the trace: the record it reads, through its mapping. */
async function datasetRow(hiddenPatterns: string[]) {
  const tree = compose({
    resolve: clickHouseHolding({ ageDays: 1, asked: [], spanRows: [FEEDBACK_SPAN_ROW] }),
    plans: planWithWindow(null),
    dataPrivacy: createApiFixture<DataPrivacyApi>({
      getResolvedForProjects: async () => ({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        customAttributes: hiddenPatterns.map((pattern) => ({
          pattern,
          disposition: "restrict",
          audience: resolveAudience({ admins: true }),
        })),
      }),
    }),
  });
  const record = await tree.getById({ projectId: PROJECT, traceId: TRACE });
  const ofEvent = (subkey: string) => ({ source: "events", key: "order_feedback", subkey });
  const [row] = mapTraceToDatasetEntry({
    trace: traceSchema.parse(record),
    mapping: {
      feedback: ofEvent("event_details.feedback"),
      team: ofEvent("event_details.team"),
      score: ofEvent("metrics.score"),
      vote: ofEvent("metrics.vote"),
      events: { source: "events" },
      spans: { source: "spans" },
    },
    expansions: new Set(),
  });
  return row;
}

describe("given an automation that adds a trace's events to a dataset", () => {
  /** @scenario "A dataset row an automation writes follows an attribute rule on events" */
  it("writes no value of a detail or a metric a rule names, and keeps the others", async () => {
    const row = await datasetRow(["event.details.feedback", "event.metrics.score"]);

    expect(row).toMatchObject({ team: '["north"]', vote: "[1]", score: "[null]" });
    expect(row?.feedback).toContain("[REDACTED]");
    expect(JSON.stringify(row)).not.toContain("arrived late");
    expect(JSON.stringify(row)).not.toContain('score\\":4');
  });

  /** @scenario "A dataset row an automation writes follows an attribute rule on events" */
  it("writes the event as captured under no rule", async () => {
    expect(await datasetRow([])).toMatchObject({
      feedback: '["arrived late"]',
      team: '["north"]',
      score: "[4]",
      vote: "[1]",
    });
  });
});
