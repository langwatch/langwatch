/** @vitest-environment node */

/**
 * One organization moved out and back while a week or a month changes, so its newest rows are the
 * first ones of their partitions.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import type { MoveStep } from "../organization-move.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

type Client = MoveHarness["own"];

describe.skipIf(!HAS_CLICKHOUSE)("given an organization that writes when a week changes", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  /**
   * Adds a trace, `count` spans to a sum and a debit of `count` USD, written now. They are of the
   * last moment before the change, or of the first one after it.
   */
  const write = async ({
    into,
    start,
    count,
    isBefore = false,
  }: {
    into: Client;
    start: string;
    count: number;
    isBefore?: boolean;
  }) => {
    const at = `toDateTime64(${start}, 3) - toIntervalMillisecond(${isBefore ? 1 : 0})`;
    for (const query of [
      `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT 'project_a', 't${count}', ${at}, now64(3), now64(3)`,
      `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount)
        SELECT 'project_a', toStartOfHour(${at}), 'gpt', 'llm', ${count}`,
      `INSERT INTO gateway_budget_ledger_events (TenantId, BudgetId, Scope, ScopeId, Window,
          VirtualKeyId, GatewayRequestId, AmountUSD, Model, ProviderSlot, Status, OccurredAt,
          EventTimestamp)
        SELECT 'project_a', 'b1', 'project', 'project_a', 'DAY', 'vk', 'r${count}', ${count}, 'm',
          'p', 'success', ${at}, 1`,
    ]) {
      await into.command({ query });
    }
  };

  const heldBy = async (client: Client) => {
    const [sums] = await rowsOf<{ spans: number; spent: string }>({
      client,
      query: `SELECT (SELECT toUInt32(sum(SpanCount)) FROM trace_analytics_rollup) AS spans,
        (SELECT toString(sumMerge(SpendUSD)) FROM gateway_budget_scope_totals) AS spent`,
      params: {},
    });
    return { traces: await harness.tracesOn(client), ...sums };
  };

  /** @scenario "A move while a week or a month changes keeps each row and each sum" */
  it.each([
    { what: "week", start: "toStartOfWeek(now('UTC'), 0)" },
    { what: "month", start: "toStartOfMonth(now('UTC'))" },
  ])(
    "counts every row once across a new $what, with no merge on either server",
    async ({ start }) => {
      const { shared, own } = harness;
      for (const client of [shared, own]) {
        await client.command({ query: "SYSTEM STOP MERGES trace_summaries" });
      }
      await write({ into: shared, start, count: 1, isBefore: true });
      await write({ into: shared, start, count: 2 });
      const move = async ({ direction, into, first }: MoveAcross) => {
        const added: Partial<Record<MoveStep, number>> = { prepared: first, held: first * 2 };
        const driver = await harness.driver({
          direction,
          afterStep: async (step) => {
            const count = added[step];
            delete added[step];
            if (count !== undefined) await write({ into, start, count });
          },
        });
        await driver.run();
      };

      await move({ direction: "out", into: shared, first: 4 });
      const traces = ["t1", "t2", "t4", "t8"];
      expect(await heldBy(own)).toEqual({ traces, spans: 15, spent: "15" });
      await write({ into: own, start, count: 16 });
      await move({ direction: "back", into: own, first: 32 });
      expect(await heldBy(shared)).toEqual({
        traces: ["t1", "t16", "t2", "t32", "t4", "t64", "t8"],
        spans: 127,
        spent: "127",
      });
    },
    280_000,
  );
});

interface MoveAcross {
  readonly direction: "out" | "back";
  /** The server that is left. */
  readonly into: Client;
  readonly first: number;
}
