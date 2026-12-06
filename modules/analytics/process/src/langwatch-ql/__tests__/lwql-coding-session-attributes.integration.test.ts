/**
 * @vitest-environment node
 * A dashboard widget's query over `coding_session_events` Attributes: one session's cost split
 * by the Kanban conversation or Laze channel of each turn, read through the provisioned view.
 * @see specs/coding-agent/session-attributes.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  type LangWatchQLPostgresHarness,
  mapPostgresIntoClickHouse,
  selectRows,
  startLangWatchQLClickHouse,
  startLangWatchQLPostgres,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();

const SESSION_ID = "session-og";
const NOW = Date.now();

const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

/** The widget query the usage-analytics docs show. */
const costBySourceQuery = (database: string) => `
  SELECT
    multiIf(
      Attributes['kanban.conversation'] != '', concat('kanban: ', Attributes['kanban.conversation']),
      Attributes['laze.channel'] != '', concat('laze: ', Attributes['laze.channel']),
      'other'
    ) AS Source,
    round(sumIf(CostUsd, EventKind = 'model_call'), 4) AS Cost,
    countIf(EventKind = 'model_call') AS Calls
  FROM ${database}.coding_session_events
  WHERE SessionId = '${SESSION_ID}'
  GROUP BY Source
  ORDER BY Cost DESC
`;

const SEEDS: { record: string; cost: number; attributes: Record<string, string> }[] = [
  { record: "a", cost: 1.5, attributes: { "kanban.conversation": "swift-otter" } },
  { record: "b", cost: 0.5, attributes: { "kanban.conversation": "swift-otter" } },
  { record: "c", cost: 0.75, attributes: { "laze.channel": "deploys", "laze.thread": "msg_1" } },
  { record: "d", cost: 0.25, attributes: {} },
];

describe("given one session that talks in a Kanban conversation and a Laze channel", () => {
  let harness: LangWatchQLClickHouseHarness;
  let postgres: LangWatchQLPostgresHarness;
  let tenantA: ClickHouseClient;
  let database: string;

  beforeAll(async () => {
    postgres = await startLangWatchQLPostgres();
    harness = await startLangWatchQLClickHouse({
      suite: "coding-session-attributes",
      facts: "migrated",
    });
    database = harness.names.database;
    const facts = harness.factDatabase;
    const row = (tenantId: string, index: number, seed: (typeof SEEDS)[number]) => ({
      TenantId: tenantId,
      SessionId: SESSION_ID,
      TimeUnixMs: at(NOW - (SEEDS.length - index) * 60_000),
      RecordId: `${tenantId}-${seed.record}`.padEnd(64, "0"),
      EventKind: "model_call",
      Agent: "claude_code",
      Model: "claude-opus-5-5",
      CostUsd: seed.cost,
      UpdatedAt: at(NOW),
      Attributes: seed.attributes,
    });

    await harness.admin.insert({
      table: `${facts}.coding_agent_session_events`,
      format: "JSONEachRow",
      values: [
        ...SEEDS.map((seed, index) => row(harness.tenantA.tenantId, index, seed)),
        row(harness.tenantB.tenantId, 0, {
          record: "other",
          cost: 9,
          attributes: { "kanban.conversation": "swift-otter" },
        }),
      ],
    });

    await mapPostgresIntoClickHouse({ harness, postgres });
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: facts,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views: LWQL_VIEW_CATALOG, sourceDatabase: facts });
    tenantA = await harness.restrictedClient({ keyHash: harness.tenantA.keyHash });
  }, 600_000);

  afterAll(async () => {
    await harness?.stop();
    await postgres?.stop();
  });

  /** @scenario "A dashboard groups a session's cost by an attribute" */
  it("splits the session's cost by where each turn came from", async () => {
    const rows = await selectRows<Record<string, unknown>>(tenantA, costBySourceQuery(database));

    expect(
      rows.map((row) => ({
        source: row.Source,
        cost: Number(row.Cost),
        calls: Number(row.Calls),
      })),
    ).toEqual([
      { source: "kanban: swift-otter", cost: 2, calls: 2 },
      { source: "laze: deploys", cost: 0.75, calls: 1 },
      { source: "other", cost: 0.25, calls: 1 },
    ]);
  });
});
