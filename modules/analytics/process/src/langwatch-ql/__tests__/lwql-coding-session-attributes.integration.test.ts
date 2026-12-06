/**
 * @vitest-environment node
 * A dashboard widget's query over the custom attributes of `coding_session_events`: one
 * session's cost split by the Kanban conversation or Laze channel each turn came from, on a
 * real ClickHouse. A table shaped as the catalogue's view stands in for it.
 * @see specs/coding-agent/session-attributes.feature
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";

const url =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const DATABASE = `lwql_coding_attributes_${process.pid}`;
const NOW = Date.now();

const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

/** The widget query the usage-analytics docs show. */
const COST_BY_SOURCE_QUERY = `
  SELECT
    multiIf(
      Attributes['kanban.conversation'] != '', concat('kanban: ', Attributes['kanban.conversation']),
      Attributes['laze.channel'] != '', concat('laze: ', Attributes['laze.channel']),
      'other'
    ) AS Source,
    round(sumIf(CostUsd, EventKind = 'model_call'), 4) AS Cost,
    countIf(EventKind = 'model_call') AS Calls
  FROM coding_session_events
  WHERE SessionId = 'session-og'
  GROUP BY Source
  ORDER BY Cost DESC
`;

const SEEDS: { record: string; cost: number; attributes: Record<string, string> }[] = [
  { record: "a", cost: 1.5, attributes: { "kanban.conversation": "swift-otter" } },
  { record: "b", cost: 0.5, attributes: { "kanban.conversation": "swift-otter" } },
  { record: "c", cost: 0.75, attributes: { "laze.channel": "deploys", "laze.thread": "msg_1" } },
  { record: "d", cost: 0.25, attributes: {} },
];

describe.skipIf(!url)(
  "given one session that talks in a Kanban conversation and a Laze channel",
  () => {
    let admin: ClickHouseClient;
    let client: ClickHouseClient;

    beforeAll(async () => {
      admin = createClient({ url });
      await admin.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.command({ query: `CREATE DATABASE ${DATABASE}` });
      const onDatabase = new URL(String(url));
      onDatabase.pathname = `/${DATABASE}`;
      client = createClient({ url: onDatabase.toString() });

      const view = LWQL_VIEW_CATALOG.find(
        (candidate) => candidate.name === "coding_session_events",
      );
      if (!view) throw new Error('the catalogue lacks "coding_session_events"');
      if (
        view.columns.find((column) => column.name === "Attributes")?.type !== "Map(String, String)"
      ) {
        throw new Error("the catalogue's coding_session_events lacks the Attributes map");
      }
      const columns = view.columns.map((column) => `\`${column.name}\` ${column.type}`);
      await client.command({
        query: `CREATE TABLE ${DATABASE}.coding_session_events (${columns.join(", ")}) ENGINE = Memory`,
      });
      await client.insert({
        table: `${DATABASE}.coding_session_events`,
        values: SEEDS.map((seed, index) => ({
          TenantId: "project_coding_attributes",
          SessionId: "session-og",
          TimeUnixMs: at(NOW - (SEEDS.length - index) * 60_000),
          RecordId: seed.record.padEnd(64, "0"),
          EventKind: "model_call",
          Agent: "claude_code",
          Model: "claude-opus-5-5",
          CostUsd: seed.cost,
          Attributes: seed.attributes,
        })),
        format: "JSONEachRow",
      });
    });

    afterAll(async () => {
      await admin?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await client?.close();
      await admin?.close();
    });

    /** @scenario "A dashboard groups a session's cost by an attribute" */
    it("splits the session's cost by where each turn came from", async () => {
      const result = await client.query({ query: COST_BY_SOURCE_QUERY, format: "JSONEachRow" });
      const rows = await result.json<Record<string, unknown>>();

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
  },
);
