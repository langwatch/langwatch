/**
 * What the comparison of two servers sees, over the tables of the real schema.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { nowInstant } from "@langwatch/time";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { OrganizationMoveContents } from "../organization-move.contents.ts";
import { laterInsertsOf, partsSeenBy } from "../organization-move.touched.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

type Client = MoveHarness["own"];

describe.skipIf(!HAS_CLICKHOUSE)("given an organization's rows on two servers", () => {
  let harness: MoveHarness;
  /** One moment for every row, so that no time tells two of them apart. */
  const at = nowInstant().subtract({ hours: 2 }).epochMilliseconds;

  beforeAll(async () => {
    harness = await MoveHarness.open();
  }, 180_000);
  afterAll(() => harness.close(), 60_000);

  const differencesOn = async (table: string) => {
    const contents = await OrganizationMoveContents.open({
      source: await harness.server("shared"),
      target: await harness.server("own"),
      settings: {},
      tablesAtOnce: 8,
    });
    const { differences } = await contents.differences({
      tenantIds: ["project_a"],
      withLimits: false,
    });
    return differences
      .filter((found) => found.table === table)
      .map(({ sourceRows, targetRows }) => ({ sourceRows, targetRows }));
  };

  const addSpan = ({ into, span }: { into: Client; span: string }) =>
    into.command({
      query: `INSERT INTO stored_spans (ProjectionId, TenantId, TraceId, SpanId, StartTime, EndTime, SpanName, CreatedAt, UpdatedAt)
        SELECT 'p', 'project_a', 't1', {span:String}, at, at, 'n', at, at
        FROM (SELECT fromUnixTimestamp64Milli(${at}) AS at)`,
      query_params: { span },
    });

  const addEvaluation = ({
    into,
    trace,
    status = "processed",
    label = null,
  }: {
    into: Client;
    trace: string;
    status?: string;
    label?: string | null;
  }) =>
    into.command({
      query: `INSERT INTO trace_evaluation_analytics (TenantId, TraceId, EvaluationId, OccurredAt, UpdatedAt, TraceOccurredAt, Status, Label, Sign, Revision)
        SELECT 'project_a', {trace:String}, 'e1', at, at, at, {status:String}, {label:Nullable(String)}, 1, 1
        FROM (SELECT fromUnixTimestamp64Milli(${at}) AS at)`,
      query_params: { trace, status, label },
    });

  /** @scenario "A row that differs in its key alone is a difference" */
  it("sees two spans of one moment with other keys, and none once both hold both", async () => {
    const { shared, own } = harness;
    await addSpan({ into: shared, span: "s1" });
    await addSpan({ into: own, span: "s2" });

    expect(await differencesOn("stored_spans")).toEqual([{ sourceRows: 1, targetRows: 1 }]);

    await addSpan({ into: shared, span: "s2" });
    await addSpan({ into: own, span: "s1" });
    expect(await differencesOn("stored_spans")).toEqual([]);
  }, 60_000);

  describe("when only the rows of the last minutes are compared", () => {
    const TABLE = "trace_summaries";
    const NEVER = { tables: new Map(), changing: new Set<string>() };

    afterEach(async () => {
      for (const client of [harness.shared, harness.own]) {
        await client.command({ query: `TRUNCATE TABLE ${TABLE}` });
      }
    });

    /** Versions of one trace: each is written a second after the one before. */
    const addVersion = ({ into, version }: { into: Client; version: number }) =>
      into.command({
        query: `INSERT INTO ${TABLE} (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
          SELECT 'project_a', 't1', at, at, at + toIntervalSecond({version:UInt8})
          FROM (SELECT fromUnixTimestamp64Milli(${at}) AS at)`,
        query_params: { version },
      });

    const recentDifferences = async () => {
      const [source, target] = [await harness.server("shared"), await harness.server("own")];
      const options = { source, target, settings: {}, tablesAtOnce: 8 };
      const contents = await OrganizationMoveContents.open(options);
      const parts = await partsSeenBy({ server: source });
      const inserts = {
        source: laterInsertsOf({ before: NEVER, after: parts }),
        target: laterInsertsOf({ before: NEVER, after: await partsSeenBy({ server: target }) }),
      };
      return contents.recentDifferences({
        tenantIds: ["project_a"],
        partitions: new Map([[TABLE, [...(parts.tables.get(TABLE)?.keys() ?? [])]]]),
        recent: { since: nowInstant().subtract({ hours: 3 }).toString(), inserts },
      });
    };

    /** @scenario "Rows that one server merged and the other did not are the same" */
    it.each(["shared", "own"] as const)(
      "sees no difference where %s merged",
      async (merged) => {
        for (const into of [harness.shared, harness.own]) {
          await into.command({ query: `SYSTEM STOP MERGES ${TABLE}` });
          for (const version of [1, 2, 3]) await addVersion({ into, version });
        }
        await harness[merged].command({ query: `SYSTEM START MERGES ${TABLE}` });
        await harness[merged].command({ query: `OPTIMIZE TABLE ${TABLE} FINAL` });

        expect(await recentDifferences()).toEqual([]);
      },
      60_000,
    );

    /** @scenario "The comparison of the recent rows finds a row that is not the same" */
    it.each([
      { what: "is missing", version: null, targetRows: 0 },
      { what: "has an older version", version: 1, targetRows: 1 },
    ])(
      "names the partition of a row that $what",
      async ({ version, targetRows }) => {
        await addVersion({ into: harness.shared, version: 2 });
        if (version !== null) await addVersion({ into: harness.own, version });

        expect(await recentDifferences()).toMatchObject([
          { table: TABLE, sourceRows: 1, targetRows },
        ]);
      },
      60_000,
    );
  });

  /** @scenario "An old row that a newer one in another week hides is compared as well" */
  it("sees that the old row of a trace is missing, where a later week has a newer one", async () => {
    const { shared, own } = harness;
    const addTrace = ({ into, week }: { into: Client; week: number }) =>
      into.command({
        query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
          SELECT 'project_a', 't1', at, at, at
          FROM (SELECT fromUnixTimestamp64Milli(${at}) - toIntervalWeek({week:UInt8}) AS at)`,
        query_params: { week },
      });
    for (const into of [shared, own]) await addTrace({ into, week: 0 });
    expect(await differencesOn("trace_summaries")).toEqual([]);

    await addTrace({ into: shared, week: 2 });
    expect(await differencesOn("trace_summaries")).toEqual([{ sourceRows: 1, targetRows: 0 }]);
  }, 60_000);

  /** @scenario "An evaluation with another result is a difference" */
  it.each([
    { what: "status", trace: "t1", other: { status: "error" } },
    { what: "label", trace: "t2", other: { label: "good" } },
  ])(
    "sees one revision of an evaluation with another $what",
    async ({ trace, other }) => {
      const { shared, own } = harness;
      await shared.command({ query: "TRUNCATE TABLE trace_evaluation_analytics" });
      await own.command({ query: "TRUNCATE TABLE trace_evaluation_analytics" });
      await addEvaluation({ into: shared, trace });
      await addEvaluation({ into: own, trace });
      expect(await differencesOn("trace_evaluation_analytics")).toEqual([]);

      await own.command({ query: "TRUNCATE TABLE trace_evaluation_analytics" });
      await addEvaluation({ into: own, trace, ...other });
      expect(await differencesOn("trace_evaluation_analytics")).toEqual([
        { sourceRows: 1, targetRows: 1 },
      ]);
    },
    60_000,
  );
});
