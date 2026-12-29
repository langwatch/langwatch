/**
 * Rows that the live server deleted and a move added again, more of them than one statement holds.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { partsFor } from "../organization-copy.parts.ts";
import { rowsOf } from "../organization-copy.replicas.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const EVENTS = 1_000;
/** Of a statement here, so that the rows that came back take several. */
const KEYS_AT_ONCE = 100;
/** What the live server deleted: about half of the events. */
const DELETED = "IdempotencyKey < '8'";

describe.skipIf(!HAS_CLICKHOUSE)("given deleted rows that a move added again", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    for (const client of [harness.shared, harness.own]) {
      await client.command({
        query: `INSERT INTO event_log (TenantId, AggregateType, AggregateId, EventId, EventType,
            IdempotencyKey, EventPayload, EventOccurredAt, EventTimestamp)
          SELECT 'project_a', 'trace', id, id, 'made_up', id, '{}', {at:Int64}, 1
          FROM (SELECT hex(MD5(toString(number))) AS id FROM numbers({count:UInt32}))`,
        query_params: { count: EVENTS, at: 1_766_000_000_000 },
      });
    }
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  const eventsOn = async (which: "shared" | "own") => {
    const [row] = await rowsOf<{ deleted: number; others: number; week: string }>({
      client: harness[which],
      query: `SELECT toUInt32(countIf(${DELETED})) AS deleted, any(_partition_id) AS week,
        toUInt32(countIf(NOT (${DELETED}))) AS others FROM event_log`,
      params: {},
    });
    return row ?? { deleted: 0, others: 0, week: "" };
  };

  /** @scenario "Rows that came back are deleted again, however many there are" */
  it("deletes them from every part of the keys, and keeps the others", async () => {
    const before = await eventsOn("own");
    expect(partsFor({ rows: before.deleted, keysAtOnce: KEYS_AT_ONCE })).toBeGreaterThan(2);
    const copy = await harness.copyOut({
      request: {
        kind: "late",
        window: { since: undefined, until: undefined },
        only: ["event_log"],
      },
      keysAtOnce: KEYS_AT_ONCE,
    });

    await copy.dropReturned({
      returned: [
        {
          table: "event_log",
          partitions: [before.week],
          key: ["TenantId", "AggregateType", "AggregateId", "IdempotencyKey"],
          version: "EventTimestamp",
          deletedSince: [DELETED],
        },
      ],
    });

    expect(await eventsOn("own")).toEqual({ ...before, deleted: 0 });
    expect(await eventsOn("shared")).toEqual(before);
  }, 120_000);
});
