/** @vitest-environment node */

/**
 * One organization moved to its own server and back while its app writes and deletes rows.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import { OrganizationMoveServer } from "../organization-move.server.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

const UNEXPECTED = /Different|tries again|Opened again/;
const UNEXPECTED_OR_REPEATED = /Different|tries again|Opened again|Repeated/;
/** On the organization's own server only: one LangWatchQL fills, and one without a tenant. */
const OWN_TABLES = ["lwql_project_keys", "own_notes"];
const OWN_TABLE = "(KeyHash String, Owner String) ENGINE = MergeTree ORDER BY KeyHash";

type Client = MoveHarness["own"];

async function onEachOwnTable({ own, query }: { own: Client; query: (table: string) => string }) {
  for (const table of OWN_TABLES) await own.command({ query: query(table) });
}

async function writeOwnTables({ own }: { own: Client }) {
  await onEachOwnTable({
    own,
    query: (table) => `INSERT INTO ${table} VALUES ('k1', 'project_a')`,
  });
  await own.command({ query: "ALTER TABLE lwql_project_keys DELETE WHERE Owner = 'project_a'" });
}

async function openWithTraces(options?: Parameters<typeof MoveHarness.open>[0]) {
  const harness = await MoveHarness.open(options);
  for (const trace of ["t1", "t2", "t3"]) await harness.add({ into: harness.shared, trace });
  await harness.add({ into: harness.shared, trace: "g1", tenant: "project_globex" });
  return harness;
}

describe.skipIf(!HAS_CLICKHOUSE)("given an organization and every table of the schema", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await openWithTraces({ tables: "all" });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  const move = async (options: Parameters<MoveHarness["driver"]>[0]) =>
    (await harness.driver(options)).run();

  /** @scenario "The driver moves an organization to its staged server" */
  it("moves its rows, records its label and says how long writes waited", async () => {
    const { late } = await move({ direction: "out" });

    expect(await harness.tracesOn(harness.own)).toEqual(["t1", "t2", "t3"]);
    expect(await harness.ledger.read()).toMatchObject({
      phase: "open",
      writeDatabase: null,
      recordedLabel: "acme",
    });
    expect(late).toEqual([]);
    expect(harness.said).toContainEqual(expect.stringMatching(/^Switched\. Writes waited \d/));
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);

  /** @scenario "An organization that moves straight back keeps its rows" */
  it("keeps every row on a move out and straight back", async () => {
    const { shared, own } = harness;
    await move({ direction: "out" });
    await harness.add({ into: own, trace: "t4", hoursAgo: 0 });
    await harness.remove({ from: own, trace: "t1" });
    await move({ direction: "back" });

    expect(await harness.tracesOn(shared)).toEqual(["g1", "t2", "t3", "t4"]);
    expect(await harness.ledger.read()).toMatchObject({ phase: "open", recordedLabel: null });
    expect(harness.said.filter((line) => UNEXPECTED.test(line))).toEqual([]);
    expect(harness.said.filter((line) => line.startsWith("Repeated"))).toEqual([
      "Repeated 1 deletes and updates on the target",
    ]);
  }, 180_000);
});

describe.skipIf(!HAS_CLICKHOUSE)("given an organization on the shared server", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await openWithTraces();
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  const move = async (options: Parameters<MoveHarness["driver"]>[0]) =>
    (await harness.driver(options)).run();

  /** @scenario "A table on one server only holds no writes up" */
  it("waits for no table that the shared server lacks, and repeats no delete there", async () => {
    const { shared, own } = harness;
    await move({ direction: "out" });
    await onEachOwnTable({ own, query: (table) => `CREATE TABLE ${table} ${OWN_TABLE}` });
    const settled = vi.spyOn(OrganizationMoveServer.prototype, "settle");
    await move({
      direction: "back",
      afterStep: async (step) => {
        if (step === "prepared") await writeOwnTables({ own });
        if (step === "held") await harness.add({ into: own, trace: "t4", hoursAgo: 0 });
      },
    });
    const { database } = await harness.server("shared");
    const waitedFor = settled.mock.calls.flatMap(([{ tables }], call) =>
      settled.mock.contexts[call]?.database === database ? tables : [],
    );
    settled.mockRestore();

    expect(waitedFor.length).toBeGreaterThan(0);
    expect(waitedFor).not.toContain("lwql_project_keys");
    expect(waitedFor).not.toContain("own_notes");
    expect(await harness.tracesOn(shared)).toEqual(["g1", "t1", "t2", "t3", "t4"]);
    expect(harness.said.filter((line) => UNEXPECTED_OR_REPEATED.test(line))).toEqual([]);
  }, 180_000);

  /** @scenario "A repeated delete reaches the rows of one organization alone" */
  it("repeats a delete that names no tenant without another organization's row", async () => {
    const { shared, own } = harness;
    await move({ direction: "out" });
    await harness.add({ into: own, trace: "g1" });
    await own.command({
      query: "ALTER TABLE trace_summaries DELETE WHERE TraceId = 't1' OR TraceId = 'g1'",
    });
    await move({ direction: "back" });

    const query = "SELECT TenantId AS tenant, TraceId AS trace FROM trace_summaries ORDER BY trace";
    expect(await rowsOf({ client: shared, query, params: {} })).toEqual([
      { tenant: "project_globex", trace: "g1" },
      { tenant: "project_a", trace: "t2" },
      { tenant: "project_a", trace: "t3" },
    ]);
  }, 180_000);

  /** @scenario "A project made while its organization moves is moved with it" */
  it.each(["copied", "prepared", "held"] as const)(
    "moves the rows of a project made after %s",
    async (madeAfter) => {
      const { late } = await move({
        direction: "out",
        afterStep: async (step) => {
          if (step !== madeAfter) return;
          harness.tenants.push("project_new");
          const tenant = "project_new";
          await harness.add({ into: harness.shared, trace: "n1", tenant, hoursAgo: 0 });
        },
      });

      // A version copied by two deltas is one row once its parts merge.
      const held = new Set(await harness.tracesOn(harness.own));
      expect([...held]).toEqual(["n1", "t1", "t2", "t3"]);
      expect(late).toEqual([]);
      expect(harness.said.filter((line) => /tries again/.test(line))).toEqual([]);
    },
    180_000,
  );

  /** @scenario "A project made while its organization moves is moved with it" */
  it("copies a project made after the first copy before the writes wait", async () => {
    const tenant = "project_new";
    let beforeTheHold: string[] = [];

    await move({
      direction: "out",
      afterStep: async (step) => {
        if (step === "held") beforeTheHold = await harness.tracesOn(harness.own);
        if (step !== "copied") return;
        harness.tenants.push(tenant);
        await harness.add({ into: harness.shared, trace: "n1", tenant, hoursAgo: 0 });
      },
    });

    expect(beforeTheHold).toContain("n1");
  }, 180_000);

  /** @scenario "A row deleted just before or during the first copy does not come back" */
  it("leaves out a row deleted before the copy, while its delete still runs, or after", async () => {
    const { shared } = harness;
    await harness.remove({ from: shared, trace: "t1" });
    await shared.command({ query: "SYSTEM STOP MERGES trace_summaries" });
    await harness.remove({ from: shared, trace: "t2" });
    await harness.add({ into: shared, trace: "t5" });
    const moved = move({
      direction: "out",
      afterStep: async (step) => {
        if (step === "copied") await harness.remove({ from: shared, trace: "t3" });
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const saidBeforeItsEnd = [...harness.said];
    await shared.command({ query: "SYSTEM START MERGES trace_summaries" });
    await moved;

    expect(saidBeforeItsEnd).toEqual([]);
    expect(await harness.tracesOn(harness.own)).toEqual(["t5"]);
    expect(harness.said.filter((line) => UNEXPECTED.test(line))).toEqual([]);
  }, 180_000);

  /** @scenario "The last copy of a move makes, renames and drops no table" */
  it("adds what a rollup gained since the last delta once, with inserts alone", async () => {
    const { shared, own } = harness;
    const count = (spans: number) =>
      shared.command({
        query: `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount) SELECT 'project_a', toStartOfHour(now64(3)), 'gpt', 'llm', ${spans}`,
      });
    const spansOn = async (client: typeof shared) => {
      const [row] = await rowsOf<{ spans: number }>({
        client,
        query:
          "SELECT toUInt32(sum(SpanCount)) AS spans FROM trace_analytics_rollup WHERE TenantId = 'project_a'",
        params: {},
      });
      return row?.spans;
    };
    await count(3);
    const sent = [vi.spyOn(shared, "command"), vi.spyOn(own, "command")];
    let duringTheLastCopy: string[] = [];
    await move({
      direction: "out",
      afterStep: async (step) => {
        if (step === "held") await count(4);
        if (step === "closed") for (const spy of sent) spy.mockClear();
        if (step === "last copy") {
          duringTheLastCopy = sent.flatMap(({ mock }) => mock.calls.map(([{ query }]) => query));
        }
      },
    });

    expect(await spansOn(own)).toBe(7);
    expect(duringTheLastCopy.filter((query) => query.startsWith("INSERT"))).not.toEqual([]);
    expect(duringTheLastCopy.filter((query) => !/^INSERT|FLUSH ASYNC/.test(query))).toEqual([]);
  }, 180_000);

  /** @scenario "A gateway debit counts once across the switch and the way back" */
  it("counts each gateway debit once in the ledger and in its budget's total", async () => {
    const { shared, own } = harness;
    const debit = ({ into, request }: { into: typeof shared; request: string }) =>
      into.command({
        query: `INSERT INTO gateway_budget_ledger_events (TenantId, BudgetId, Scope, ScopeId, Window, VirtualKeyId, GatewayRequestId, AmountUSD, AmountNanoUSD, Model, ProviderSlot, Status, OccurredAt, EventTimestamp)
          SELECT 'project_a', 'budget', 'project', 'project_a', 'MONTH', 'vk', '${request}', '0.01', 10000000, 'm', 's', 'success', now64(3), now64(3)`,
      });
    const countedOn = async (client: typeof shared) => {
      const [ledger, total] = await Promise.all([
        rowsOf<{ requests: string[] }>({
          client,
          query:
            "SELECT arraySort(groupArray(GatewayRequestId)) AS requests FROM gateway_budget_ledger_events WHERE TenantId = 'project_a'",
          params: {},
        }),
        rowsOf<{ spent: number }>({
          client,
          query:
            "SELECT toFloat64(sumMerge(SpendNanoUSD)) / 1e9 AS spent FROM gateway_budget_scope_totals WHERE TenantId = 'project_a'",
          params: {},
        }),
      ]);
      return { requests: ledger[0]?.requests, spent: total[0]?.spent };
    };
    await debit({ into: shared, request: "before" });
    await move({
      direction: "out",
      afterStep: async (step) => {
        if (step === "copied") await debit({ into: shared, request: "during" });
      },
    });
    const onOwn = await countedOn(own);
    await debit({ into: own, request: "on its own" });
    await move({ direction: "back" });
    await debit({ into: shared, request: "z after" });

    expect(onOwn).toEqual({ requests: ["before", "during"], spent: 0.02 });
    expect(await countedOn(shared)).toEqual({
      requests: ["before", "during", "on its own", "z after"],
      spent: 0.04,
    });
  }, 180_000);
});
