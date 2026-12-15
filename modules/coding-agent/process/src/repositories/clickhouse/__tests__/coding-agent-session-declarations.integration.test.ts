/**
 * @vitest-environment node
 * @see modules/coding-agent/specs/session-declarations.feature
 * The declarations copy over the migrated ClickHouse: 00143's view copies each new row, and the
 * fill copies the rows the view never saw, then marks the target filled.
 */
import { createHash, randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CodingAgentSessionDeclarationsFillService } from "../../../services/coding-agent-session-declarations-fill.service.ts";
import type { CodingAgentSessionDeclarationsRepository } from "../../coding-agent-session-declarations.repository.ts";
import { CODING_AGENT_ID_INDEXES } from "../clickhouse.coding-agent-id-indexes.database.ts";
import { CodingAgentSessionDeclarationsClickHouseRepository } from "../clickhouse.coding-agent-session-declarations.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const tenantId = `test-coding-agent-declarations-${tag}`;
const sessionId = `${tag}-session`;
const SHARED = { key: "shared" };

let clickHouse: ClickHouseClient;
let repository: CodingAgentSessionDeclarationsClickHouseRepository;

/** An hour ago plus `seconds`, so the rows stay inside their retention whenever this runs. */
const hourAgoPlus = (seconds: number): string =>
  new Date(Date.now() - 3_600_000 + seconds * 1_000).toISOString();

const sessionEvent = ({ kind, at }: { kind: string; at: string }) => ({
  TenantId: tenantId,
  SessionId: sessionId,
  TimeUnixMs: at,
  RecordId: createHash("sha256").update(`${tag}:${kind}`).digest("hex"),
  EventKind: kind,
  TraceId: `${tag}-trace-${kind}`,
  Attributes: kind.endsWith("attributes_declared") ? { "kanban.card": kind } : {},
  UpdatedAt: at,
  _retention_days: 49,
});

type CopiedRow = {
  EventKind: string;
  TraceId: string;
  Attributes: Record<string, string>;
  _retention_days: number;
};

async function copiedRows(): Promise<CopiedRow[]> {
  const result = await clickHouse.query({
    query:
      "SELECT EventKind, TraceId, Attributes, _retention_days " +
      "FROM coding_agent_session_declarations FINAL " +
      "WHERE TenantId = {tenantId:String} ORDER BY TimeUnixMs",
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return result.json<CopiedRow>();
}

async function deleteWhere(where: string): Promise<void> {
  await clickHouse.command({
    query: `ALTER TABLE coding_agent_session_declarations DELETE WHERE ${where}`,
    query_params: { tenantId },
    clickhouse_settings: { mutations_sync: "2" },
  });
}

/** A GDPR erasure as trace and coding-agent run it, but for the copy, whose delete came first. */
async function eraseFromSource(traceId: string): Promise<void> {
  const now = new Date().toISOString();
  await clickHouse.insert({
    table: "trace_removals",
    values: [
      {
        TenantId: tenantId,
        TraceId: traceId,
        State: "deleted",
        OccurredAt: now,
        RemovedAt: now,
        RemovedByUserId: `${tag}-user`,
        UpdatedAt: now,
      },
    ],
    format: "JSONEachRow",
  });
  await clickHouse.command({
    query:
      "ALTER TABLE coding_agent_session_events DELETE " +
      "WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}",
    query_params: { tenantId, traceId },
    clickhouse_settings: { mutations_sync: "2" },
  });
}

const byTraceId = (rows: readonly CopiedRow[]): CopiedRow[] =>
  rows.toSorted((left, right) => left.TraceId.localeCompare(right.TraceId));

async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [provisioned] = await startTestClickHouseEndpoints({
    suite: "analytics-migrated",
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the schema suite");
  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: provisioned.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: provisioned.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}

const EXPECTED: CopiedRow[] = [
  {
    EventKind: "user_prompt",
    TraceId: `${tag}-trace-user_prompt`,
    Attributes: {},
    _retention_days: 49,
  },
  {
    EventKind: "prompt_attributes_declared",
    TraceId: `${tag}-trace-prompt_attributes_declared`,
    Attributes: { "kanban.card": "prompt_attributes_declared" },
    _retention_days: 49,
  },
  {
    EventKind: "attributes_declared",
    TraceId: `${tag}-trace-attributes_declared`,
    Attributes: { "kanban.card": "attributes_declared" },
    _retention_days: 49,
  },
];

describe.skipIf(!clickHouseUrl)("the session declarations copy (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    repository = CodingAgentSessionDeclarationsClickHouseRepository.create({
      clickhouse: vendorQueryClient({ vendor: clickHouse, indexes: CODING_AGENT_ID_INDEXES }),
    });
    await clickHouse.insert({
      table: "coding_agent_session_events",
      values: [
        sessionEvent({ kind: "user_prompt", at: hourAgoPlus(0) }),
        sessionEvent({ kind: "prompt_attributes_declared", at: hourAgoPlus(5) }),
        sessionEvent({ kind: "api_request", at: hourAgoPlus(6) }),
        sessionEvent({ kind: "attributes_declared", at: hourAgoPlus(300) }),
      ],
      format: "JSONEachRow",
    });
  }, 600_000);

  afterAll(async () => {
    await clickHouse?.close();
  });

  /** @scenario "The declarations copy takes every new prompt and declaration from the session events" */
  it("copies each new prompt and declaration, and no other kind", async () => {
    expect(await copiedRows()).toEqual(EXPECTED);
  });

  /** @scenario "The fill copies older sessions' declarations and marks the target filled" */
  it("copies the rows the view never saw back, and marks the target filled", async () => {
    // As if the rows predate the view: gone from the copy, and the target not yet filled.
    await deleteWhere("TenantId = {tenantId:String}");
    await deleteWhere("TenantId = ''");
    expect(await copiedRows()).toEqual([]);

    await CodingAgentSessionDeclarationsFillService.create({ declarations: repository }).fill({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      onProgress: () => Promise.resolve(),
    });

    expect(await copiedRows()).toEqual(EXPECTED);
    expect(await repository.isFilled({ target: SHARED })).toBe(true);
  });

  /** @scenario "The fill copies older sessions' declarations and marks the target filled" */
  it("leaves one row per declaration when a partition is copied again", async () => {
    for (const partitionId of await repository.partitions({ target: SHARED })) {
      expect(
        await repository.copy({ target: SHARED, partition: partitionId, slice: 0, slices: 1 }),
      ).toEqual({ ok: true });
    }

    expect(await copiedRows()).toEqual(EXPECTED);
  });

  /** @scenario "A trace erased while the fill copies is gone from the copy once it is marked" */
  it("leaves out of the marked copy a trace erased after the fill copied it", async () => {
    const erasedTraceId = `${tag}-trace-erased`;
    await clickHouse.insert({
      table: "coding_agent_session_events",
      values: [
        {
          ...sessionEvent({ kind: "attributes_declared", at: hourAgoPlus(600) }),
          RecordId: createHash("sha256").update(`${tag}:erased`).digest("hex"),
          TraceId: erasedTraceId,
        },
      ],
      format: "JSONEachRow",
    });
    await deleteWhere("TenantId = {tenantId:String}");
    await deleteWhere("TenantId = ''");
    // Every partition is copied, the erased trace with it, before the erasure lands.
    const erasedMidFill: CodingAgentSessionDeclarationsRepository = {
      targets: () => repository.targets(),
      partitions: (input) => repository.partitions(input),
      copy: (input) => repository.copy(input),
      isFilled: (input) => repository.isFilled(input),
      eraseDeletedTraces: async (input) => {
        expect((await copiedRows()).map((row) => row.TraceId)).toContain(erasedTraceId);
        await eraseFromSource(erasedTraceId);
        await repository.eraseDeletedTraces(input);
      },
      markFilled: (input) => repository.markFilled(input),
    };

    await CodingAgentSessionDeclarationsFillService.create({ declarations: erasedMidFill }).fill({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      onProgress: () => Promise.resolve(),
    });

    expect(await copiedRows()).toEqual(EXPECTED);
    expect(await repository.isFilled({ target: SHARED })).toBe(true);
  });

  /** @scenario "The hash slices of a partition together copy it whole, each row once" */
  it("copies each partition in two hash slices that split its sessions", async () => {
    // These ids were chosen to land in both hash slices (CI confirms each slice is non-empty),
    // so keep them as they are.
    const sliceSessions = Array.from({ length: 8 }, (_, index) => `slice-session-${index}`);
    const sliceEvent = (session: string, index: number) => ({
      ...sessionEvent({ kind: "attributes_declared", at: hourAgoPlus(900 + index) }),
      SessionId: session,
      RecordId: createHash("sha256").update(`${tag}:${session}`).digest("hex"),
      TraceId: `${tag}-trace-${session}`,
    });
    const sliceRows: CopiedRow[] = sliceSessions.map((session) => ({
      EventKind: "attributes_declared",
      TraceId: `${tag}-trace-${session}`,
      Attributes: { "kanban.card": "attributes_declared" },
      _retention_days: 49,
    }));
    const copyAll = async ({ slice, slices }: { slice: number; slices: number }) => {
      await deleteWhere("TenantId = {tenantId:String}");
      for (const partition of await repository.partitions({ target: SHARED })) {
        expect(await repository.copy({ target: SHARED, partition, slice, slices })).toEqual({
          ok: true,
        });
      }
      return copiedRows();
    };
    await clickHouse.insert({
      table: "coding_agent_session_events",
      values: sliceSessions.map(sliceEvent),
      format: "JSONEachRow",
    });

    try {
      const first = await copyAll({ slice: 0, slices: 2 });
      const second = await copyAll({ slice: 1, slices: 2 });

      expect(first).not.toEqual([]);
      expect(second).not.toEqual([]);
      const firstTraces = first.map((row) => row.TraceId);
      expect(second.filter((row) => firstTraces.includes(row.TraceId))).toEqual([]);
      expect(byTraceId([...first, ...second])).toEqual(byTraceId([...EXPECTED, ...sliceRows]));
    } finally {
      await clickHouse.command({
        query:
          "ALTER TABLE coding_agent_session_events DELETE " +
          "WHERE TenantId = {tenantId:String} AND has({sessions:Array(String)}, SessionId)",
        query_params: { tenantId, sessions: sliceSessions },
        clickhouse_settings: { mutations_sync: "2" },
      });
      // Back to the copy the other tests read: every prompt and declaration, once.
      await copyAll({ slice: 0, slices: 1 });
    }
  });
});
