/**
 * The reconciler sends a stored retention rule along unchanged, in either of its two forms.
 * Spec: packages/clickhouse-migrations/specs/stored-retention-rule.feature
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const clickhouseMocks = vi.hoisted(() => {
  const client = { query: vi.fn(), command: vi.fn(), close: vi.fn() };
  return { client, createClient: vi.fn(() => client) };
});

vi.mock("@clickhouse/client", () => ({ createClient: clickhouseMocks.createClient }));

import { reconcileTTL, TIERED_STORAGE_POLICY } from "../ttl.reconciler.ts";

const PLAIN =
  "if(_retention_days > 0, toDateTime(StartTime) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))";
const FORMS = [
  { form: "without a condition", rule: PLAIN },
  { form: "with a condition", rule: `${PLAIN} WHERE _retention_days > 0` },
];
const MOVE_49 = "toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold'";
const HOT_DAYS_30 = { CLICKHOUSE_COLD_STORAGE_SPANS_TTL_DAYS: "30" };
const METADATA_ONLY = " SETTINGS materialize_ttl_after_modify = 0";

function givenStoredSpans({ ttl }: { ttl: string[] }): void {
  clickhouseMocks.client.query.mockResolvedValue({
    json: async () => [
      {
        name: "stored_spans",
        storage_policy: TIERED_STORAGE_POLICY,
        engine_full:
          "ReplicatedReplacingMergeTree('/t', '{replica}', UpdatedAt) ORDER BY (TenantId) " +
          `TTL ${ttl.join(", ")} SETTINGS index_granularity = 8192`,
      },
    ],
  });
}

async function statementsOf({
  coldStorageEnabled,
  hotDayOverrides,
  managedTables,
}: {
  coldStorageEnabled: boolean;
  hotDayOverrides?: Record<string, string>;
  managedTables?: string[];
}): Promise<string[]> {
  await reconcileTTL({
    connectionUrl: "http://localhost:8123/default",
    coldStorageEnabled,
    hotDayOverrides,
    managedTables,
  });
  return clickhouseMocks.client.command.mock.calls.map(
    (call) => (call[0] as { query: string }).query,
  );
}

function modifyTTL(...elements: string[]): string {
  return `ALTER TABLE \`default\`.\`stored_spans\` MODIFY TTL ${elements.join(",\n  ")}${METADATA_ONLY}`;
}

describe("reconcileTTL() on a table that stores a retention rule", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clickhouseMocks.client.command.mockResolvedValue(undefined);
    clickhouseMocks.client.close.mockResolvedValue(undefined);
  });

  describe.each(FORMS)("given the rule is stored $form", ({ rule }) => {
    describe.each([
      { handed: "no managed tables", managedTables: undefined },
      { handed: "the table as managed", managedTables: ["stored_spans"] },
    ])("when the reconciler is handed $handed", ({ managedTables }) => {
      /** @scenario "A table in sync keeps its retention rule in either form" */
      it("changes nothing on a table in sync", async () => {
        givenStoredSpans({ ttl: [MOVE_49, rule] });
        expect(await statementsOf({ coldStorageEnabled: true, managedTables })).toEqual([]);
      });

      /** @scenario "A table in sync keeps its retention rule in either form" */
      it("changes nothing with cold storage off and no move clause", async () => {
        givenStoredSpans({ ttl: [rule] });
        expect(await statementsOf({ coldStorageEnabled: false, managedTables })).toEqual([]);
      });

      /** @scenario "Changing the hot days keeps the retention rule as stored" */
      it("sends the rule as stored with new hot days", async () => {
        givenStoredSpans({ ttl: [MOVE_49, rule] });
        expect(
          await statementsOf({
            coldStorageEnabled: true,
            hotDayOverrides: HOT_DAYS_30,
            managedTables,
          }),
        ).toEqual([modifyTTL("toDateTime(EndTime) + INTERVAL 30 DAY TO VOLUME 'cold'", rule)]);
      });

      /** @scenario "Turning cold storage on keeps the retention rule as stored" */
      it("sends the rule as stored when it adds the move clause", async () => {
        givenStoredSpans({ ttl: [rule] });
        expect(await statementsOf({ coldStorageEnabled: true, managedTables })).toEqual([
          modifyTTL("toDateTime(EndTime) + INTERVAL 49 DAY TO VOLUME 'cold'", rule),
        ]);
      });

      /** @scenario "Turning cold storage off keeps the retention rule as stored" */
      /** @scenario "Reconciling a retention rule starts no work on stored rows" */
      it("sends the rule as stored when it drops the move clause", async () => {
        givenStoredSpans({ ttl: [MOVE_49, rule] });
        expect(await statementsOf({ coldStorageEnabled: false, managedTables })).toEqual([
          modifyTTL(rule),
        ]);
      });
    });

    it("replaces a RetentionClass clause and keeps the rule as stored", async () => {
      const legacy =
        "toDateTime(StartTime) + toIntervalDay(30) WHERE RetentionClass = 'thirty_days'";
      givenStoredSpans({ ttl: [MOVE_49, legacy, rule] });
      expect(await statementsOf({ coldStorageEnabled: true })).toEqual([
        modifyTTL("toDateTime(EndTime) + INTERVAL 49 DAY TO VOLUME 'cold'", rule),
      ]);
    });
  });

  describe("given the table stores no retention rule and no table is handed as managed", () => {
    /** @scenario "Changing the hot days adds no retention rule to a table without one" */
    it("writes only the move clause", async () => {
      givenStoredSpans({ ttl: [MOVE_49] });
      expect(
        await statementsOf({ coldStorageEnabled: true, hotDayOverrides: HOT_DAYS_30 }),
      ).toEqual([modifyTTL("toDateTime(EndTime) + INTERVAL 30 DAY TO VOLUME 'cold'")]);
    });
  });
});
