/**
 * @vitest-environment node
 * Archive, restore and GDPR erasure end to end over ClickHouse and each requests tier: services,
 * commands, projections, the erase job and the rows they leave. Spec: trace-removal.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { ProjectApi } from "@langwatch/project-contract";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNERS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { traceQueryClientFor } from "../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseTraceErasureStorageRepository } from "../../../repositories/clickhouse/clickhouse.trace-erasure-storage.repository.ts";
import { ClickHouseTraceRemovalRepository } from "../../../repositories/clickhouse/clickhouse.trace-removal.repository.ts";
import { MemoryTraceErasureRequestRepository } from "../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { PrismaTraceErasureRequestRepository } from "../../../repositories/prisma/prisma.trace-erasure-request.repository.ts";
import type { TraceErasureRequestRepository } from "../repositories/trace-erasure-request.repository.ts";
import type { TraceErasureStorageRepository } from "../repositories/trace-erasure-storage.repository.ts";
import { TraceErasureService } from "../services/trace-erasure.service.ts";
import { TraceRemovalService } from "../services/trace-removal.service.ts";
import { TraceRemovalDriver } from "./support/trace-removal.driver.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const clickHouseConfigured = testClickHouseConfigured();

const run = nanoid(8).toLowerCase();
const ORG = `org-removal-${run}`;
const SUPPORT = `support-agent-${run}`;
const TRIAGE = `triage-${run}`;
const CONTENT = `content-${run}`;
const ANA = "user-ana";
const BEN = "user-ben";
const DEC_2_2026 = Date.UTC(2026, 11, 2, 9, 30);
const MAR_2_2027 = Date.UTC(2027, 2, 2, 9, 30);

const NAMES: Record<string, string> = {
  [SUPPORT]: "support-agent",
  [TRIAGE]: "triage",
  [CONTENT]: "content",
};

let ch: ClickHouseClient;
let prisma: PrismaClient;
/** The tier under test holds the erasure requests; both run the same cases. */
let requestsTier: TraceErasureRequestRepository;
/** Who holds traces:delete where; Ben holds it nowhere. */
let removers: Map<string, Set<string>>;
let failNextErase = 0;
let failNextMediaErase = 0;
/** Trace's own successful deletes, so a retry for another owner shows it does not run again. */
let storageErases = 0;
/** What Stored Object was asked to erase; its own erasure is proven in its package. */
const erasedMedia: { projectId: string; ownerKind: string; ownerIds: readonly string[] }[] = [];
const storedObjects: Pick<StoredObjectApi, "deleteOwnerObjects"> = {
  deleteOwnerObjects: async (input) => {
    if (failNextMediaErase > 0) {
      failNextMediaErase -= 1;
      throw new Error("the object store refused the delete");
    }
    erasedMedia.push(input);
    return { deletedObjects: input.ownerIds.length };
  },
};

const projects: Pick<
  ProjectApi,
  "getOrganizationId" | "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds"
> = {
  getOrganizationId: async () => ORG,
  findLiveNonGovernanceIdsByOrganization: async () => [SUPPORT, TRIAGE, CONTENT],
  listNamesByIds: async ({ projectIds }) =>
    projectIds.map((id) => ({
      id,
      name: NAMES[id] ?? id,
      slug: NAMES[id] ?? id,
      teamId: `team-${run}`,
      organizationId: ORG,
      isPersonal: false,
      ownerUserId: null,
      kind: "application",
    })),
};

const authz: Pick<AuthzApi, "canBatchByIds"> = {
  canBatchByIds: async ({ principal, projects: asked }) => ({
    teams: new Map(),
    organizationRole: null,
    projects: new Map(
      asked.map(({ projectId }) => [
        projectId,
        principal.type === "user" && (removers.get(principal.id)?.has(projectId) ?? false),
      ]),
    ),
  }),
};

const users: Pick<UserApi, "getProfiles"> = {
  getProfiles: async ({ userIds }) =>
    userIds.map(
      (id) =>
        ({
          id,
          name: id === ANA ? "Ana" : "Ben",
          email: `${id}@acme.test`,
        }) as never,
    ),
};

function compose({
  peerOwners = {},
}: {
  peerOwners?: ConstructorParameters<typeof TraceRemovalDriver>[0]["peerOwners"];
} = {}) {
  const queryClient = traceQueryClientFor(ch);
  const removals = ClickHouseTraceRemovalRepository.create(queryClient);
  const requests = requestsTier;
  const realStorage = ClickHouseTraceErasureStorageRepository.create(queryClient);
  const storage: TraceErasureStorageRepository = {
    eraseTraces: async (input) => {
      if (failNextErase > 0) {
        failNextErase -= 1;
        throw new Error("ClickHouse refused the delete");
      }
      storageErases += 1;
      await realStorage.eraseTraces(input);
    },
  };
  const driver = new TraceRemovalDriver({
    removals,
    requests,
    storage,
    storedObjects,
    peerOwners,
  });
  const removal = TraceRemovalService.create({
    removals,
    retention: { getRetentionDays: async () => 90 },
    users,
    commands: driver.commands,
  });
  const erasure = TraceErasureService.create({
    removals,
    requests,
    projects,
    authz,
    users,
    commands: driver.commands,
    recovery: driver.recovery,
  });
  return { driver, removal, erasure, requests };
}

/** A peer owner whose delete fails its first `failures` deliveries; keeps each marking's owners. */
function failingOwner({ failures }: { failures: number }) {
  let left = failures;
  const asked: (readonly string[] | undefined)[] = [];
  const erase = async (marked: TraceErasureTracesMarkedEventData): Promise<void> => {
    asked.push(marked.owners);
    if (left <= 0) return;
    left -= 1;
    throw new Error("evaluation_runs refused the delete");
  };
  return { erase, asked };
}

async function insert(table: string, values: Record<string, unknown>[]): Promise<void> {
  await ch.insert({
    table,
    values,
    format: "JSONEachRow",
    clickhouse_settings: {
      async_insert: 0,
      wait_for_async_insert: 0,
      date_time_input_format: "best_effort",
    },
  });
}

/** One trace as ingestion leaves it: its summary, a span and its own event. */
async function seedTrace({
  projectId,
  traceId,
  userId = "someone-else",
  occurredAt = Date.now(),
}: {
  projectId: string;
  traceId: string;
  userId?: string;
  occurredAt?: number;
}): Promise<void> {
  const at = new Date(occurredAt).toISOString();
  await insert("trace_summaries", [
    {
      ProjectionId: `proj-${nanoid()}`,
      TenantId: projectId,
      TraceId: traceId,
      Version: "v1",
      Attributes: { "langwatch.user_id": userId },
      OccurredAt: at,
      CreatedAt: at,
      UpdatedAt: at,
      ComputedInput: `Find the order for jane@acme.com (${traceId})`,
      ComputedOutput: "Here is the order",
      SpanCount: 1,
      LastEventOccurredAt: at,
    },
  ]);
  await insert("stored_spans", [
    {
      ProjectionId: `proj-${nanoid()}`,
      TenantId: projectId,
      TraceId: traceId,
      SpanId: `span-${traceId}`,
      StartTime: at,
      EndTime: at,
      DurationMs: 1,
      SpanName: "llm",
      SpanKind: 1,
      ServiceName: "test",
      StatusCode: 1,
      ScopeName: "test",
      CreatedAt: at,
      UpdatedAt: at,
    },
  ]);
  await insert("event_log", [
    eventRow({ tenantId: projectId, aggregateType: "trace", aggregateId: traceId, occurredAt }),
  ]);
}

function eventRow({
  tenantId,
  aggregateType,
  aggregateId,
  occurredAt,
}: {
  tenantId: string;
  aggregateType: string;
  aggregateId: string;
  occurredAt: number;
}) {
  return {
    TenantId: tenantId,
    IdempotencyKey: `key-${nanoid()}`,
    AggregateType: aggregateType,
    AggregateId: aggregateId,
    EventId: `event-${nanoid()}`,
    EventType: `lw.test.${aggregateType}`,
    EventVersion: "v1",
    EventTimestamp: occurredAt,
    EventOccurredAt: occurredAt,
    EventPayload: "{}",
  };
}

async function countRows({
  table,
  tenantId,
  traceIds,
}: {
  table: string;
  tenantId: string;
  traceIds: string[];
}): Promise<number> {
  const result = await ch.query({
    query: `SELECT count() AS n FROM ${table} WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
    query_params: { tenantId, traceIds },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ n: string }>();
  return Number(row?.n ?? 0);
}

async function countEvents({
  tenantId,
  aggregateType,
  aggregateIds,
}: {
  tenantId: string;
  aggregateType: string;
  aggregateIds: string[];
}): Promise<number> {
  const result = await ch.query({
    query: `SELECT count() AS n FROM event_log WHERE TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)}`,
    query_params: { tenantId, aggregateType, aggregateIds },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ n: string }>();
  return Number(row?.n ?? 0);
}

/** Meters each trace as ingestion does, under an organization of its own. */
async function billTraces({
  projectId,
  traceIds,
}: {
  projectId: string;
  traceIds: string[];
}): Promise<string> {
  const organizationId = `org-billed-${nanoid()}`;
  const at = new Date().toISOString();
  const keys = { OrganizationId: organizationId, TenantId: projectId };
  await insert(
    "billable_events",
    traceIds.map((traceId) => ({
      ...keys,
      EventId: `event-${nanoid()}`,
      EventType: "lw.obs.trace.span_received",
      DeduplicationKey: `${projectId}:${traceId}`,
      EventTimestamp: at,
    })),
  );
  await insert(
    "usage_trace_meter",
    traceIds.map((TraceId) => ({ ...keys, Month: `${at.slice(0, 7)}-01`, TraceId })),
  );
  return organizationId;
}

/** What the invoice and the usage page count: entitlement's two meter tables. */
async function billedUsage(organizationId: string): Promise<{ events: number; traces: number }> {
  const count = async (query: string) => {
    const result = await ch.query({
      query: `${query} WHERE OrganizationId = {organizationId:String}`,
      query_params: { organizationId },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ n: string }>();
    return Number(row?.n ?? 0);
  };
  return {
    events: await count("SELECT countDistinct(DeduplicationKeyHash) AS n FROM billable_events"),
    traces: await count("SELECT countDistinct(TenantId, TraceId) AS n FROM usage_trace_meter"),
  };
}

const trace = (name: string) => `${name}-${run}-${nanoid(6)}`;

async function requestCount(): Promise<number> {
  return (await requestsTier.findByOrganization({ organizationId: ORG, limit: 1_000 })).length;
}

const TIERS = ["postgres", "memory"] as const;

describe.skipIf(!DB_URL || !clickHouseConfigured).each(TIERS)(
  "given ACME's traces in three projects, requests kept in %s",
  (tier) => {
    beforeAll(async () => {
      ch = await startMigratedTraceClickHouse();
      if (tier === "memory") {
        requestsTier = MemoryTraceErasureRequestRepository.create();
        return;
      }
      prisma = PrismaConnectionService.create({
        guard: PrismaTenancyGuardService.create(),
        logger: createLogger("trace-removal-integration"),
      }).connect(
        PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }),
      ).client as PrismaClient;
      requestsTier = PrismaTraceErasureRequestRepository.create(prisma);
    });

    afterAll(async () => {
      if (tier === "memory") return;
      await prisma?.traceErasureRequest.deleteMany({ where: { organizationId: ORG } });
      await prisma?.$disconnect();
    });

    const asAdminEverywhere = () => {
      removers = new Map([[ANA, new Set([SUPPORT, TRIAGE, CONTENT])]]);
    };

    describe("when Ana archives three traces from the selection bar", () => {
      /** @scenario Archiving several traces from the selection bar archives each of them */
      /** @scenario Archives are not listed as erasure requests */
      it("archives each of them and files no erasure request", async () => {
        asAdminEverywhere();
        const { removal, erasure } = compose();
        const traceIds = [trace("test"), trace("test"), trace("test")];
        for (const traceId of traceIds) await seedTrace({ projectId: SUPPORT, traceId });
        const before = await erasure.listErasureRequests({
          organizationId: ORG,
          callerUserId: ANA,
        });

        const answer = await removal.archiveTraces({
          projectId: SUPPORT,
          traceIds,
          callerUserId: ANA,
        });

        expect(answer.archived).toBe(3);
        for (const traceId of traceIds) {
          const state = await removal.traceRemovalState({ projectId: SUPPORT, traceId });
          expect(state.state).toBe("archived");
        }
        const after = await erasure.listErasureRequests({ organizationId: ORG, callerUserId: ANA });
        expect(after.requests).toEqual(before.requests);
      });
    });

    describe("when Ana archives a trace that arrived on Dec 2, 2026 in a project kept 90 days", () => {
      /** @scenario An archived trace is answered with when it will be erased */
      /** @scenario A link to an archived trace says when it will be erased */
      it("answers that it is erased on Mar 2, 2027, and a link says who archived it and when", async () => {
        asAdminEverywhere();
        const { removal } = compose();
        const traceId = trace("dec2");
        await seedTrace({ projectId: SUPPORT, traceId, occurredAt: DEC_2_2026 });

        const answer = await removal.archiveTraces({
          projectId: SUPPORT,
          traceIds: [traceId],
          callerUserId: ANA,
        });

        expect(answer.eraseAt).toBe(MAR_2_2027);
        const state = await removal.traceRemovalState({ projectId: SUPPORT, traceId });
        expect(state).toMatchObject({
          state: "archived",
          removedBy: { id: ANA, name: "Ana" },
          eraseAt: MAR_2_2027,
          requestId: null,
        });
        expect(state.removedAt).toEqual(expect.any(Number));
      });
    });

    describe("when Ana restores a trace she archived", () => {
      it("reads it as visible again", async () => {
        asAdminEverywhere();
        const { removal } = compose();
        const traceId = trace("restore");
        await seedTrace({ projectId: SUPPORT, traceId });
        await removal.archiveTraces({ projectId: SUPPORT, traceIds: [traceId], callerUserId: ANA });

        const answer = await removal.restoreTraces({
          projectId: SUPPORT,
          traceIds: [traceId],
          callerUserId: ANA,
        });

        expect(answer.restored).toBe(1);
        expect((await removal.traceRemovalState({ projectId: SUPPORT, traceId })).state).toBe(
          "visible",
        );
      });
    });

    describe("when Ana deletes a trace forever (GDPR) with a reference", () => {
      /** @scenario Deleting a trace forever hides it at once and records an erasure request */
      /** @scenario A link to a trace deleted forever shows only that it is gone */
      /** @scenario A trace already deleted forever cannot be restored */
      it("hides it at once, records the request as marked, and refuses to restore it", async () => {
        asAdminEverywhere();
        const { removal, erasure } = compose();
        const traceId = trace("jane");
        await seedTrace({ projectId: SUPPORT, traceId });

        const filed = await erasure.requestTraceErasure({
          projectId: SUPPORT,
          traceIds: [traceId],
          reference: "DSR-2291",
          source: "drawer",
          callerUserId: ANA,
        });

        expect(filed.traceCount).toBe(1);
        const state = await removal.traceRemovalState({ projectId: SUPPORT, traceId });
        expect(state).toMatchObject({
          state: "deleted",
          eraseAt: null,
          requestId: filed.requestId,
        });
        const record = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(record).toMatchObject({
          traceCount: 1,
          reference: "DSR-2291",
          status: "marked",
          requestedBy: { id: ANA, name: "Ana", email: `${ANA}@acme.test` },
          subject: { kind: "traces", userId: null, source: "drawer" },
          projects: [{ id: SUPPORT, name: "support-agent" }],
        });
        await expect(
          removal.restoreTraces({ projectId: SUPPORT, traceIds: [traceId], callerUserId: ANA }),
        ).rejects.toMatchObject({ code: "trace_deleted" });
      });
    });

    describe("when Ana archives 3 of the month's 10 traces and deletes 2 forever (GDPR)", () => {
      /** @scenario Removed traces stay on usage and the invoice */
      it("still counts all 10 traces on both billing meters after the erase", async () => {
        asAdminEverywhere();
        const { removal, erasure, driver } = compose();
        const traceIds = Array.from({ length: 10 }, () => trace("billed"));
        for (const traceId of traceIds) await seedTrace({ projectId: SUPPORT, traceId });
        const organizationId = await billTraces({ projectId: SUPPORT, traceIds });
        expect(await billedUsage(organizationId)).toEqual({ events: 10, traces: 10 });
        const deleted = traceIds.slice(3, 5);

        await removal.archiveTraces({
          projectId: SUPPORT,
          traceIds: traceIds.slice(0, 3),
          callerUserId: ANA,
        });
        await erasure.requestTraceErasure({
          projectId: SUPPORT,
          traceIds: deleted,
          source: "table",
          callerUserId: ANA,
        });
        await driver.drain({ rounds: 3 });

        const left = { table: "trace_summaries", tenantId: SUPPORT };
        expect(await countRows({ ...left, traceIds: deleted })).toBe(0);
        expect(await countRows({ ...left, traceIds })).toBe(8);
        expect(await billedUsage(organizationId)).toEqual({ events: 10, traces: 10 });
      });
    });

    describe("when the erasure job runs for a marked request", () => {
      /** @scenario The background job erases the trace's rows from storage */
      /** @scenario The erasure moves through its statuses in order */
      it("erases the trace's rows and events, keeps the rest, and finishes as done", async () => {
        asAdminEverywhere();
        const { erasure, driver } = compose();
        const traceId = trace("erase");
        const kept = trace("kept");
        await seedTrace({ projectId: SUPPORT, traceId });
        await seedTrace({ projectId: SUPPORT, traceId: kept });
        const projectEvents = () =>
          countEvents({
            tenantId: SUPPORT,
            aggregateType: "trace_project",
            aggregateIds: [SUPPORT],
          });
        const projectEventsBefore = await projectEvents();
        // The project's usage milestones and the request's own record live on other aggregates.
        await insert("event_log", [
          eventRow({
            tenantId: SUPPORT,
            aggregateType: "trace_project",
            aggregateId: SUPPORT,
            occurredAt: Date.now(),
          }),
        ]);

        const filed = await erasure.requestTraceErasure({
          projectId: SUPPORT,
          traceIds: [traceId],
          source: "table",
          callerUserId: ANA,
        });
        await driver.drain({ rounds: 3 });

        for (const table of ["trace_summaries", "stored_spans"]) {
          expect(await countRows({ table, tenantId: SUPPORT, traceIds: [traceId] })).toBe(0);
          expect(await countRows({ table, tenantId: SUPPORT, traceIds: [kept] })).toBe(1);
        }
        const traceEvents = (ids: string[]) =>
          countEvents({ tenantId: SUPPORT, aggregateType: "trace", aggregateIds: ids });
        expect(await traceEvents([traceId])).toBe(0);
        expect(await traceEvents([kept])).toBe(1);
        expect(await projectEvents()).toBe(projectEventsBefore + 1);
        const statuses = driver.events.map((event) => event.type);
        expect(statuses.indexOf("lw.trace_erasure.traces_marked")).toBeLessThan(
          statuses.indexOf("lw.trace_erasure.erasing_started"),
        );
        expect(statuses.indexOf("lw.trace_erasure.erasing_started")).toBeLessThan(
          statuses.indexOf("lw.trace_erasure.completed"),
        );
        const record = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(record.status).toBe("done");
        expect(record.finishedAt).toEqual(expect.any(Number));
        expect(record.progressPercent).toBe(100);
        expect(record.timeline.map((entry) => entry.kind)).toEqual([
          "requested",
          "marked",
          "erasing_started",
          "project_erased",
          "done",
        ]);
      });
    });

    describe("when the storage delete fails once", () => {
      /** @scenario A failed erasure is retried and never reported done */
      it("stays unfinished after the failure and is done only after the retry erased it", async () => {
        asAdminEverywhere();
        const { erasure, driver } = compose();
        const traceId = trace("retry");
        await seedTrace({ projectId: TRIAGE, traceId });
        failNextErase = 1;

        const filed = await erasure.requestTraceErasure({
          projectId: TRIAGE,
          traceIds: [traceId],
          source: "drawer",
          callerUserId: ANA,
        });
        await driver.drain({ rounds: 1 });

        expect(driver.failures.map((failure) => failure.job)).toContain("eraseMarkedTraces");
        const failed = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(failed.status).not.toBe("done");
        expect(
          await countRows({ table: "trace_summaries", tenantId: TRIAGE, traceIds: [traceId] }),
        ).toBe(1);

        await driver.drain({ rounds: 3 });

        const done = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(done.status).toBe("done");
        expect(
          await countRows({ table: "trace_summaries", tenantId: TRIAGE, traceIds: [traceId] }),
        ).toBe(0);
      });
    });

    describe("when trace's own rows are erased but the media delete fails once", () => {
      /** @scenario Deleting forever also erases the traces' stored media */
      /** @scenario The request is done only when every owner erased every chunk */
      it("stays erasing with trace's part recorded, and is done once the media are erased", async () => {
        asAdminEverywhere();
        const { erasure, driver } = compose();
        const traceId = trace("media");
        await seedTrace({ projectId: CONTENT, traceId });
        failNextMediaErase = 1;

        const filed = await erasure.requestTraceErasure({
          projectId: CONTENT,
          traceIds: [traceId],
          source: "drawer",
          callerUserId: ANA,
        });
        await driver.drain({ rounds: 1 });

        const erasedBy = () =>
          driver.events
            .filter((event) => event.type === "lw.trace_erasure.traces_erased")
            .map((event) => (event.data as { owner: string }).owner);
        expect(erasedBy()).toContain("trace");
        expect(erasedBy()).not.toContain("stored-object");
        const waiting = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(waiting.status).toBe("erasing");
        expect(
          await countRows({ table: "trace_summaries", tenantId: CONTENT, traceIds: [traceId] }),
        ).toBe(0);

        await driver.drain({ rounds: 3 });

        expect(erasedMedia).toContainEqual({
          projectId: CONTENT,
          ownerKind: "trace",
          ownerIds: [traceId],
        });
        expect(new Set(erasedBy())).toEqual(new Set(TRACE_ERASURE_OWNERS));
        const done = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(done.status).toBe("done");
      });
    });

    describe("when evaluation's delete keeps failing through every retry", () => {
      /** @scenario An owner that keeps failing marks the request failed, naming the owner */
      /** @scenario Retrying a request failed by one owner asks only that owner again */
      it("reads failed naming evaluation, and a retry asks evaluation alone and finishes", async () => {
        asAdminEverywhere();
        const evaluation = failingOwner({ failures: TRACE_ERASURE_CHUNK_ATTEMPTS });
        const { erasure, driver, requests } = compose({
          peerOwners: { evaluation: evaluation.erase },
        });
        const traceId = trace("evaluation-stuck");
        await seedTrace({ projectId: CONTENT, traceId });

        const filed = await erasure.requestTraceErasure({
          projectId: CONTENT,
          traceIds: [traceId],
          source: "drawer",
          callerUserId: ANA,
        });
        await driver.drain({ rounds: TRACE_ERASURE_CHUNK_ATTEMPTS + 2 });

        expect(driver.pendingJobs).toBe(0);
        const failed = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(failed.status).toBe("failed");
        expect(failed.timeline.at(-1)).toMatchObject({
          kind: "failed",
          projectId: CONTENT,
          detail: "evaluation_runs refused the delete",
        });
        const record = await requests.findById({ organizationId: ORG, requestId: filed.requestId });
        const chunk = record?.progress[CONTENT]?.chunks["0"];
        expect(chunk?.failure?.owners).toEqual(["evaluation"]);
        expect(new Set(chunk?.erasedBy)).toEqual(
          new Set(TRACE_ERASURE_OWNERS.filter((owner) => owner !== "evaluation")),
        );
        const trailBefore = { storage: storageErases, media: erasedMedia.length };

        const retried = await erasure.retryErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(retried.retriedChunkCount).toBe(1);
        await driver.drain({ rounds: 3 });

        expect(evaluation.asked.at(-1)).toEqual(["evaluation"]);
        expect({ storage: storageErases, media: erasedMedia.length }).toEqual(trailBefore);
        const done = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(done.status).toBe("done");
      });
    });

    describe("when the storage delete keeps failing through every retry", () => {
      /** @scenario An erasure whose retries run out reads Failed */
      /** @scenario Retrying a failed erasure marks its failed traces again and finishes it */
      it("records the request failed, then a retry erases the traces and finishes it", async () => {
        asAdminEverywhere();
        const { erasure, driver } = compose();
        const traceId = trace("stuck");
        await seedTrace({ projectId: CONTENT, traceId });
        failNextErase = TRACE_ERASURE_CHUNK_ATTEMPTS;

        const filed = await erasure.requestTraceErasure({
          projectId: CONTENT,
          traceIds: [traceId],
          source: "drawer",
          callerUserId: ANA,
        });
        await driver.drain({ rounds: TRACE_ERASURE_CHUNK_ATTEMPTS + 2 });

        expect(driver.pendingJobs).toBe(0);
        const failed = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(failed.status).toBe("failed");
        expect(failed.timeline.at(-1)).toMatchObject({
          kind: "failed",
          projectId: CONTENT,
          detail: "ClickHouse refused the delete",
        });
        expect(
          await countRows({ table: "trace_summaries", tenantId: CONTENT, traceIds: [traceId] }),
        ).toBe(1);

        const retried = await erasure.retryErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(retried.retriedChunkCount).toBe(1);
        const again = await erasure.retryErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(again.retriedChunkCount).toBe(0);
        await driver.drain({ rounds: 3 });

        const done = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(done.status).toBe("done");
        expect(done.timeline.map((entry) => entry.kind)).toEqual([
          "requested",
          "marked",
          "erasing_started",
          "failed",
          "retried",
          "project_erased",
          "done",
        ]);
        expect(
          await countRows({ table: "trace_summaries", tenantId: CONTENT, traceIds: [traceId] }),
        ).toBe(0);
      });
    });

    describe("given traces with one user ID in support-agent and triage", () => {
      const userId = `Cust_${run}_${tier}`;
      const supportTraces = [trace("u"), trace("u"), trace("u")];
      const triageTraces = [trace("u"), trace("u")];

      beforeAll(async () => {
        for (const traceId of supportTraces)
          await seedTrace({ projectId: SUPPORT, traceId, userId });
        for (const traceId of triageTraces) await seedTrace({ projectId: TRIAGE, traceId, userId });
      });

      /** @scenario Finding a person's traces counts them per project before anything happens */
      it("counts them per project, listing every project, and hides nothing", async () => {
        asAdminEverywhere();
        const { erasure, removal } = compose();

        const found = await erasure.listTracesByUser({
          organizationId: ORG,
          userId,
          callerUserId: ANA,
        });

        expect(found.total).toBe(5);
        expect(found.projects).toEqual([
          { projectId: SUPPORT, projectName: "support-agent", count: 3 },
          { projectId: TRIAGE, projectName: "triage", count: 2 },
          { projectId: CONTENT, projectName: "content", count: 0 },
        ]);
        const [first] = supportTraces;
        expect(
          (await removal.traceRemovalState({ projectId: SUPPORT, traceId: first! })).state,
        ).toBe("visible");
      });

      /** @scenario Projects the requester cannot remove traces from are left out */
      it("leaves out the projects where Ana is only a member", async () => {
        removers = new Map([[ANA, new Set([SUPPORT])]]);
        const { erasure, removal } = compose();
        const partialUser = `${userId}-partial`;
        const supportTrace = trace("p");
        const triageTrace = trace("p");
        await seedTrace({ projectId: SUPPORT, traceId: supportTrace, userId: partialUser });
        await seedTrace({ projectId: TRIAGE, traceId: triageTrace, userId: partialUser });

        const found = await erasure.listTracesByUser({
          organizationId: ORG,
          userId: partialUser,
          callerUserId: ANA,
        });
        const filed = await erasure.requestUserErasure({
          organizationId: ORG,
          userId: partialUser,
          callerUserId: ANA,
        });

        expect(found.projects.map((project) => project.projectId)).toEqual([SUPPORT]);
        expect(filed.traceCount).toBe(1);
        expect(
          (await removal.traceRemovalState({ projectId: SUPPORT, traceId: supportTrace })).state,
        ).toBe("deleted");
        expect(
          (await removal.traceRemovalState({ projectId: TRIAGE, traceId: triageTrace })).state,
        ).toBe("visible");
      });

      /** @scenario Erasing a person covers every project in the organization by default */
      /** @scenario The erasure record keeps the user ID as typed and no trace content */
      it("hides every trace with that user ID in both projects and records one request", async () => {
        asAdminEverywhere();
        const { erasure, removal } = compose();

        const filed = await erasure.requestUserErasure({
          organizationId: ORG,
          userId,
          reference: "DSR-3001",
          callerUserId: ANA,
        });

        expect(filed.traceCount).toBe(5);
        for (const traceId of supportTraces) {
          expect((await removal.traceRemovalState({ projectId: SUPPORT, traceId })).state).toBe(
            "deleted",
          );
        }
        for (const traceId of triageTraces) {
          expect((await removal.traceRemovalState({ projectId: TRIAGE, traceId })).state).toBe(
            "deleted",
          );
        }
        const record = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(record).toMatchObject({
          subject: { kind: "user_id", userId, source: "settings" },
          traceCount: 5,
          requestedBy: { id: ANA },
          reference: "DSR-3001",
        });
        expect(record.projects.map((project) => project.name).toSorted()).toEqual([
          "support-agent",
          "triage",
        ]);
        expect(record.timeline.map((entry) => entry.kind)).toEqual(["requested", "marked"]);
        const stored = await requestsTier.findById({
          organizationId: ORG,
          requestId: filed.requestId,
        });
        expect(
          JSON.stringify(stored, (_key, value) =>
            typeof value === "bigint" ? String(value) : value,
          ),
        ).not.toMatch(/jane@acme\.com|Here is the order|span-/);
      });

      /** @scenario Traces that arrive later with the same user ID are kept */
      it("keeps a trace that arrives with that user ID after the request finished", async () => {
        asAdminEverywhere();
        const { erasure, removal, driver } = compose();
        const laterUser = `${userId}-later`;
        const erased = trace("before");
        await seedTrace({ projectId: SUPPORT, traceId: erased, userId: laterUser });
        const filed = await erasure.requestUserErasure({
          organizationId: ORG,
          userId: laterUser,
          callerUserId: ANA,
        });
        await driver.drain({ rounds: 3 });
        const finished = await erasure.getErasureRequest({
          organizationId: ORG,
          requestId: filed.requestId,
          callerUserId: ANA,
        });
        expect(finished.status).toBe("done");

        const arrived = trace("after");
        await seedTrace({ projectId: SUPPORT, traceId: arrived, userId: laterUser });

        expect(
          (await removal.traceRemovalState({ projectId: SUPPORT, traceId: arrived })).state,
        ).toBe("visible");
        expect(
          await countRows({ table: "trace_summaries", tenantId: SUPPORT, traceIds: [arrived] }),
        ).toBe(1);
        const found = await erasure.listTracesByUser({
          organizationId: ORG,
          userId: laterUser,
          callerUserId: ANA,
        });
        expect(found.total).toBe(1);
      });
    });

    describe("given two erasure requests and one archive", () => {
      /** @scenario The request history lists only GDPR erasure requests, newest first */
      it("lists the two requests, newest first", async () => {
        asAdminEverywhere();
        const { erasure, removal } = compose();
        const [first, second, archived] = [trace("h"), trace("h"), trace("h")];
        for (const traceId of [first!, second!, archived!]) {
          await seedTrace({ projectId: CONTENT, traceId });
        }

        const older = await erasure.requestTraceErasure({
          projectId: CONTENT,
          traceIds: [first!],
          source: "drawer",
          callerUserId: ANA,
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        const newer = await erasure.requestTraceErasure({
          projectId: CONTENT,
          traceIds: [second!],
          source: "drawer",
          callerUserId: ANA,
        });
        await removal.archiveTraces({
          projectId: CONTENT,
          traceIds: [archived!],
          callerUserId: ANA,
        });

        const { requests } = await erasure.listErasureRequests({
          organizationId: ORG,
          callerUserId: ANA,
        });
        const ids = requests.map((request) => request.id);
        expect(ids.indexOf(newer.requestId)).toBeLessThan(ids.indexOf(older.requestId));
        expect(ids.indexOf(older.requestId)).toBeGreaterThanOrEqual(0);
        for (const request of requests) {
          expect(request.subject.kind === "traces" || request.subject.kind === "user_id").toBe(
            true,
          );
        }
        expect(
          requests.every(
            (request, index) =>
              index === 0 || request.requestedAt <= requests[index - 1]!.requestedAt,
          ),
        ).toBe(true);
      });
    });

    describe("given Ben, who holds traces:delete in no project", () => {
      /** @scenario A member does not see the request history */
      it("is refused the history as forbidden", async () => {
        asAdminEverywhere();
        const { erasure } = compose();

        await expect(
          erasure.listErasureRequests({ organizationId: ORG, callerUserId: BEN }),
        ).rejects.toMatchObject({ code: "forbidden" });
      });

      /** @scenario A requester who can remove traces in no project is refused */
      it("is refused a person's trace count and erasure as forbidden, filing nothing", async () => {
        asAdminEverywhere();
        const { erasure } = compose();
        const before = await requestCount();

        await expect(
          erasure.listTracesByUser({ organizationId: ORG, userId: "cust_8812", callerUserId: BEN }),
        ).rejects.toMatchObject({ code: "forbidden" });
        await expect(
          erasure.requestUserErasure({
            organizationId: ORG,
            userId: "cust_8812",
            callerUserId: BEN,
          }),
        ).rejects.toMatchObject({ code: "forbidden" });
        expect(await requestCount()).toBe(before);
      });
    });

    describe("given no trace carries user ID cust_0000", () => {
      /** @scenario A person with no traces files nothing */
      it("refuses because no trace matches and records no request", async () => {
        asAdminEverywhere();
        const { erasure } = compose();
        const before = await requestCount();

        await expect(
          erasure.requestUserErasure({
            organizationId: ORG,
            userId: `cust_0000_${run}`,
            callerUserId: ANA,
          }),
        ).rejects.toMatchObject({ code: "no_matching_traces" });
        expect(await requestCount()).toBe(before);
      });
    });
  },
);
