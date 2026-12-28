/**
 * Rows that are written again, sent late or lost while an organization moves.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { setTimeout } from "node:timers/promises";

import { nowInstant } from "@langwatch/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CopyBeginning } from "../organization-copy.began.ts";
import { rowsOf } from "../organization-copy.replicas.ts";
import { OrganizationMoveContents } from "../organization-move.contents.ts";
import { laterInsertsOf, partsSeenBy } from "../organization-move.touched.ts";
import type { MoveStep } from "../organization-move.ts";
import { MOST_KEYS } from "../organization-move.updated.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

type Client = MoveHarness["own"];

const NEVER = { tables: new Map(), changing: new Set<string>() };

describe.skipIf(!HAS_CLICKHOUSE)("given spans of an organization on two servers", () => {
  let harness: MoveHarness;
  const TABLE = "stored_spans";
  const now = nowInstant();

  beforeAll(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
  }, 180_000);
  afterAll(() => harness.close(), 60_000);
  afterEach(async () => {
    for (const client of [harness.shared, harness.own]) {
      await client.command({ query: `TRUNCATE TABLE ${TABLE}` });
    }
  });

  /** A span whose version is when it started, both told in minutes before now. */
  const addSpans = ({
    into,
    span,
    started = 100,
    written = 100,
    count = 1,
  }: {
    into: Client;
    span: string;
    started?: number;
    written?: number;
    count?: number;
  }) =>
    into.command({
      query: `INSERT INTO ${TABLE} (ProjectionId, TenantId, TraceId, SpanId, StartTime, EndTime, SpanName, CreatedAt, UpdatedAt)
        SELECT 'p', 'project_a', 't1', concat({span:String}, toString(number)), now - toIntervalMinute({started:UInt16}), now, 'n', now, now - toIntervalMinute({written:UInt16})
        FROM (SELECT number, fromUnixTimestamp64Milli(${now.epochMilliseconds}) AS now FROM numbers({count:UInt32}))`,
      query_params: { span, started, written, count },
    });

  const open = async () =>
    OrganizationMoveContents.open({
      source: await harness.server("shared"),
      target: await harness.server("own"),
      settings: {},
      tablesAtOnce: 8,
    });

  /** What a comparison says of the week, where a row of the last hour is a recent one. */
  const compare = async () => {
    const { differences, onlyLately } = await (
      await open()
    ).differences({
      tenantIds: ["project_a"],
      withLimits: false,
      since: now.subtract({ minutes: 60 }).toString(),
    });
    return { differs: differences.length > 0, onlyLately: onlyLately.length > 0 };
  };

  /** @scenario "An old row that is written again leaves its week to the comparison of recent rows" */
  it.each([
    { what: "a higher version", started: 90, isMerged: false },
    { what: "a higher version that a merge joined", started: 90, isMerged: true },
    { what: "the same version", started: 100, isMerged: false },
    {
      what: "a higher version, of more keys than one statement names",
      started: 90,
      isMerged: false,
      count: 60_000,
    },
  ])(
    "says that only recent rows differ after $what",
    async ({ started, isMerged, count = 3 }) => {
      const { shared, own } = harness;
      for (const span of ["s", "other"]) {
        for (const into of [shared, own]) await addSpans({ into, span, count });
      }
      await addSpans({ into: shared, span: "s", started, written: 10, count: count - 2 });
      await addSpans({ into: shared, span: "other", started: 95, written: 10 });
      if (isMerged) await shared.command({ query: `OPTIMIZE TABLE ${TABLE} FINAL` });

      expect(await compare()).toEqual({ differs: true, onlyLately: true });
    },
    60_000,
  );

  /** @scenario "A row written again hides no other difference of its week" */
  it.each([
    {
      what: "an older row that is missing",
      act: () => addSpans({ into: harness.shared, span: "missing", written: 90 }),
    },
    {
      what: "an older row with another version, and a late one with a lower version",
      act: async () => {
        await addSpans({ into: harness.shared, span: "other", started: 95 });
        await addSpans({ into: harness.own, span: "other", started: 100 });
        await addSpans({ into: harness.shared, span: "other", started: 98, written: 10 });
      },
    },
    {
      what: "a version on the new server that the old one does not have",
      act: () => addSpans({ into: harness.own, span: "s", started: 80 }),
    },
    {
      what: "more keys than are sent to the other server",
      act: async () => {
        await addSpans({ into: harness.shared, span: "many", count: MOST_KEYS + 1, written: 10 });
      },
    },
  ])(
    "says that older rows differ with $what",
    async ({ act }) => {
      const { shared, own } = harness;
      for (const into of [shared, own]) await addSpans({ into, span: "s", count: 3 });
      await addSpans({ into: shared, span: "s", started: 90, written: 10 });
      await act();

      expect(await compare()).toEqual({ differs: true, onlyLately: false });
    },
    60_000,
  );

  /** @scenario "A dry run says how many rows were written lately" */
  it("counts the rows written lately in a week, read by its latest rows or in full", async () => {
    const { shared } = harness;
    await addSpans({ into: shared, span: "old", count: 5 });
    await addSpans({ into: shared, span: "new", written: 10, count: 2 });
    const after = await partsSeenBy({ server: await harness.server("shared") });
    const named = new Map([[TABLE, [...(after.tables.get(TABLE)?.keys() ?? [])]]]);
    const none = new Map<string, readonly string[]>();
    const contents = await open();
    const count = (partitions: Record<"recent" | "full", typeof named | typeof none>) =>
      contents.readSource({
        ...partitions,
        tenantIds: ["project_a"],
        rows: {
          since: now.subtract({ minutes: 60 }).toString(),
          inserts: { source: laterInsertsOf({ before: NEVER, after }), target: new Map() },
        },
      });

    expect([...(await count({ recent: named, full: none }))]).toEqual([[TABLE, 2]]);
    expect([...(await count({ recent: none, full: named }))]).toEqual([[TABLE, 2]]);
  }, 60_000);

  /** @scenario "A week written during the trial is not counted as one the hold reads in full" */
  it.each([
    { what: "was written after the look", isLost: false },
    { what: "is missing since before the look", isLost: true },
  ])(
    "tells a recent row that $what",
    async ({ isLost }) => {
      const { shared, own } = harness;
      for (const into of [shared, own]) await addSpans({ into, span: "s", written: 10 });
      if (isLost) await addSpans({ into: shared, span: "lost", written: 10 });
      const source = await harness.server("shared");
      const look = await partsSeenBy({ server: source });
      // More keys than one statement names.
      await addSpans({ into: shared, span: "new", written: 1, count: 60_000 });
      await addSpans({ into: shared, span: "s", written: 1 });
      const after = await partsSeenBy({ server: source });
      const there = await partsSeenBy({ server: await harness.server("own") });
      const partitions = new Map([[TABLE, [...(after.tables.get(TABLE)?.keys() ?? [])]]]);
      const differing = await (
        await open()
      ).recentDifferencesBefore({
        tenantIds: ["project_a"],
        partitions,
        recent: {
          since: now.subtract({ minutes: 60 }).toString(),
          inserts: {
            source: laterInsertsOf({ before: NEVER, after }),
            target: laterInsertsOf({ before: NEVER, after: there }),
          },
        },
        later: {
          inserts: laterInsertsOf({ before: look, after }),
          since: now.subtract({ minutes: 2 }).toString(),
        },
      });

      expect(differing).toHaveLength(isLost ? 1 : 0);
    },
    60_000,
  );
});

/** Runs `act` after the last delta copied, and before the servers are compared. */
function afterTheDelta({
  harness: { ledger },
  act,
}: {
  harness: MoveHarness;
  act: () => Promise<unknown>;
}): void {
  const { recordCopied } = ledger;
  let copies = 0;
  ledger.recordCopied = async (input) => {
    await recordCopied(input);
    copies += 1;
    if (copies === 2) await act();
  };
}

/** The start of a full copy, as the staged server keeps it for the next run. */
async function copyBeganAt(harness: MoveHarness) {
  const { database } = await harness.server("own");
  const [organizationId = ""] = harness.tenants;
  return new CopyBeginning({ client: harness.own, database, organizationId }).read();
}

/** Writes as the trial compares, and lets each look for the keys written again take long then. */
function slowLookups({
  client,
  ms,
  write,
}: {
  client: Client;
  ms: number;
  write: () => Promise<unknown>;
}) {
  let isTrial = false;
  const send = client.query.bind(client);
  client.query = async (input) => {
    if (isTrial && input.query.includes(`groupArrayIf(${MOST_KEYS + 1})`)) await setTimeout(ms);
    return send(input);
  };
  return (contents: OrganizationMoveContents) => {
    const read = contents.differences.bind(contents);
    contents.differences = async (input) => {
      if (input.partitions !== undefined && !isTrial) {
        isTrial = true;
        await write();
      }
      return read(input);
    };
  };
}

/** Runs `act` once, after the first trial of the hold compared the servers. */
const afterTheTrial = (act: () => Promise<unknown>) => (contents: OrganizationMoveContents) => {
  const read = contents.differences.bind(contents);
  let isDone = false;
  contents.differences = async (input) => {
    const found = await read(input);
    // The trial is the first to name the partitions it compares.
    if (input.partitions !== undefined && !isDone) {
      isDone = true;
      await act();
    }
    return found;
  };
};

describe.skipIf(!HAS_CLICKHOUSE)("given a move while the organization changes old rows", () => {
  let harness: MoveHarness;
  const TABLE = "trace_summaries";
  const HOURS = 24 * 21;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    for (const trace of ["t1", "t2", "t3"]) {
      await harness.add({ into: harness.shared, trace, hoursAgo: HOURS });
    }
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  /** A row of the old week, new or a newer version of one, written now. */
  const write = ({ trace }: { trace: string }) =>
    harness.shared.command({
      query: `INSERT INTO ${TABLE} (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT 'project_a', '${trace}', now64(3) - toIntervalHour(${HOURS}), now64(3), now64(3)`,
    });

  const remove = ({
    from,
    trace,
    tenant = "project_a",
    isWaitedFor = true,
  }: {
    from: Client;
    trace: string;
    tenant?: string;
    isWaitedFor?: boolean;
  }) =>
    from.command({
      query: `ALTER TABLE ${TABLE} DELETE WHERE TenantId = '${tenant}' AND TraceId = '${trace}'`,
      clickhouse_settings: { mutations_sync: isWaitedFor ? "2" : "0" },
    });

  /** Another value in a row that stays where it is. No comparison of the move reads this column. */
  const change = ({ trace, text }: { trace: string; text: string }) =>
    harness.shared.command({
      query: `ALTER TABLE ${TABLE} UPDATE ComputedInput = '${text}'
        WHERE TenantId = 'project_a' AND TraceId = '${trace}'`,
      clickhouse_settings: { mutations_sync: "2" },
    });

  const rowsOn = (which: "shared" | "own") =>
    rowsOf<{ trace: string; version: string; text: string }>({
      client: harness[which],
      query: `SELECT TraceId AS trace, toString(UpdatedAt) AS version,
          ifNull(ComputedInput, '') AS text FROM ${TABLE} FINAL
        WHERE TenantId = 'project_a' ORDER BY trace`,
      params: {},
    });

  const estimates = () => harness.said.filter((line) => line.startsWith("Writes are expected"));
  const comparisons = () => harness.said.filter((line) => line.startsWith("Compared by their"));

  /** @scenario "An old row that is written again does not make the hold read its whole week" */
  it("compares the week of a row that is written again by its latest rows", async () => {
    afterTheDelta({ harness, act: () => write({ trace: "t1" }) });
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step: MoveStep) => {
        if (step === "held") await write({ trace: "t2" });
      },
    });
    await driver.run();

    expect(estimates()).toEqual([
      expect.stringMatching(/in 1 partitions by their latest rows and 0 in full/),
    ]);
    expect(comparisons()).toEqual(["Compared by their latest rows: 1 partitions, 0 in full"]);
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
  }, 180_000);

  /** @scenario "A late row with an old time is copied before the hold" */
  it("copies a week again before the hold where an older row is missing", async () => {
    afterTheDelta({
      harness,
      act: async () => {
        await harness.add({ into: harness.shared, trace: "t4", hoursAgo: HOURS });
        await write({ trace: "t1" });
      },
    });
    await (await harness.driver({ direction: "out" })).run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Older rows still differ after the trial.*: trace_summaries \d+$/),
    );
    expect(harness.said.filter((line) => line.startsWith("Writes run again"))).toEqual([]);
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
    expect(await rowsOn("own")).toHaveLength(4);
  }, 180_000);

  /** @scenario "A row written again and a delete in the same week are both brought over" */
  it("moves a row that is written again beside one that is deleted", async () => {
    afterTheDelta({
      harness,
      act: async () => {
        await write({ trace: "t1" });
        await remove({ from: harness.shared, trace: "t2" });
      },
    });
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step: MoveStep) => {
        if (step !== "held") return;
        await write({ trace: "t1" });
        await remove({ from: harness.shared, trace: "t3" });
      },
    });
    await driver.run();

    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
    expect((await rowsOn("own")).map(({ trace }) => trace)).toEqual(["t1"]);
    expect(harness.said.filter((line) => line.startsWith("Writes run again"))).toEqual([]);
  }, 180_000);

  /** @scenario "A recent row the last copy missed opens the writes again" */
  it("finds a recent row that is missing though nothing was deleted", async () => {
    let isHeld = false;
    let missed = 0;
    const driver = await harness.driver({
      direction: "out",
      timing: { holdAgainAfterMs: 100 },
      afterStep: async (step: MoveStep) => {
        if (step !== "held") return;
        isHeld = true;
        await write({ trace: "t4" });
      },
      copyOf: ({ request, copy }) => {
        if (request.kind === "last" && isHeld && missed === 0) {
          missed += 1;
          copy.copy = () => copy.plan();
        }
        return copy;
      },
    });
    await driver.run();

    expect(missed).toBe(1);
    expect(harness.said).toContainEqual(
      expect.stringMatching(/tries again: the servers differ in trace_summaries/),
    );
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
  }, 180_000);

  /** @scenario "A delete that comes after the estimate makes another one" */
  it("estimates the hold again after a delete that came behind the estimate", async () => {
    const driver = await harness.driver({
      direction: "out",
      onContents: afterTheTrial(() => remove({ from: harness.shared, trace: "t2" })),
    });
    await driver.run();

    expect(harness.said).toContain("Deletes or updates came after the estimate: it is made again");
    expect(estimates()).toEqual([
      expect.stringMatching(/and 0 in full/),
      expect.stringMatching(/and 1 in full/),
    ]);
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
  }, 180_000);

  /** @scenario "A delete of another organization after the estimate makes another one" */
  it.each([{ isWaitedFor: true }, { isWaitedFor: false }])(
    "estimates the hold again after a delete of another organization, waited for: $isWaitedFor",
    async ({ isWaitedFor }) => {
      const tenant = "project_globex";
      const { shared } = harness;
      await harness.add({ into: shared, trace: "g1", tenant, hoursAgo: HOURS });
      await harness.add({ into: shared, trace: "g2", tenant, hoursAgo: HOURS });
      // One part, so the delete writes the rows of both organizations anew.
      await shared.command({ query: `OPTIMIZE TABLE ${TABLE} FINAL` });
      const driver = await harness.driver({
        direction: "out",
        onContents: afterTheTrial(async () => {
          if (!isWaitedFor) await shared.command({ query: `SYSTEM STOP MERGES ${TABLE}` });
          await remove({ from: shared, trace: "g1", tenant, isWaitedFor });
        }),
      });
      const waits = harness.saidThat(/^Waiting for deletes or updates of trace_summaries$/);
      const moving = driver.run();
      if (!isWaitedFor) {
        await waits;
        await shared.command({ query: `SYSTEM START MERGES ${TABLE}` });
      }
      await moving;

      expect(estimates()).toEqual([
        expect.stringMatching(/and 0 in full/),
        expect.stringMatching(/and 1 in full/),
      ]);
      expect(harness.said.filter((line) => line.startsWith("Writes run again"))).toEqual([]);
      expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
      expect(await rowsOn("own")).toHaveLength(3);
    },
    180_000,
  );

  /** @scenario "The estimate leaves out what the hold never looks up" */
  it("does not count the time to look up keys, which only the trial does", async () => {
    const { shared } = harness;
    const tenant = "project_globex";
    await harness.add({ into: shared, trace: "g1", tenant, hoursAgo: HOURS });
    await harness.add({ into: shared, trace: "g2", tenant, hoursAgo: HOURS });
    await shared.command({ query: `OPTIMIZE TABLE ${TABLE} FINAL` });
    afterTheDelta({
      harness,
      act: async () => {
        await write({ trace: "t1" });
        await remove({ from: shared, trace: "g1", tenant });
      },
    });
    const onContents = slowLookups({
      client: shared,
      ms: 12_000,
      write: () => write({ trace: "t2" }),
    });
    await (await harness.driver({ direction: "out", onContents })).run();

    expect(estimates()).toEqual([expect.stringMatching(/and 1 in full [0-5]\.\d s/)]);
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
  }, 180_000);

  /** @scenario "A dry run says how many rows were written lately" */
  it("names the tables with the rows written lately", async () => {
    await write({ trace: "t1" });
    await write({ trace: "t4" });
    await (await harness.driver({ direction: "out" })).estimate();

    expect(harness.said).toContainEqual(
      expect.stringMatching(
        /^Rows written since .* of each table, of at most 1000000: trace_summaries 2$/,
      ),
    );
  }, 180_000);

  /** @scenario "A value that an update changes in place is moved" */
  it("moves values that updates changed before the hold and in it", async () => {
    afterTheDelta({ harness, act: () => change({ trace: "t1", text: "erased before" }) });
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step: MoveStep) => {
        if (step === "held") await change({ trace: "t2", text: "erased in it" });
      },
    });
    await driver.run();

    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
    expect((await rowsOn("own")).map(({ text }) => text).slice(0, 2)).toEqual([
      "erased before",
      "erased in it",
    ]);
  }, 180_000);

  /** @scenario "A copy that stopped while it deleted the old rows keeps none of them" */
  it("copies a value that changed in place while an earlier copy lay there", async () => {
    await (await harness.copyOut({ request: { kind: "full", window: {} } })).copy();
    await change({ trace: "t1", text: "erased" });
    const { own } = harness;
    const send = own.command.bind(own);
    own.command = (input) =>
      /\bDELETE\b/.test(input.query) ? Promise.reject(new Error("stopped")) : send(input);
    await expect((await harness.driver({ direction: "out" })).run()).rejects.toThrow("stopped");
    own.command = send;
    expect(await rowsOn("own")).toHaveLength(3);
    // With a start, the next run would keep the rows that lie there.
    expect(await copyBeganAt(harness)).toBeUndefined();
    await (await harness.driver({ direction: "out" })).run();

    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
    expect((await rowsOn("own"))[0]).toMatchObject({ trace: "t1", text: "erased" });
  }, 180_000);

  /** @scenario "A week written during the trial is not counted as one the hold reads in full" */
  it("names a week that was written while the trial ran", async () => {
    afterTheDelta({ harness, act: () => write({ trace: "t4" }) });
    let isWritten = false;
    const driver = await harness.driver({
      direction: "out",
      onContents: (contents) => {
        const read = contents.recentDifferences.bind(contents);
        contents.recentDifferences = async (input) => {
          if (!isWritten) await write({ trace: "t5" });
          isWritten = true;
          return read(input);
        };
      },
    });
    await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(
        /^Written during the trial, so not counted in full: trace_summaries \d+$/,
      ),
    );
    expect(estimates()).toEqual([expect.stringMatching(/and 0 in full/)]);
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
  }, 180_000);

  /** @scenario "Rows the new server lost after the comparison are brought over again" */
  it("looks up a week where the new server lost a part after the switch", async () => {
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step: MoveStep) => {
        if (step !== "switched") return;
        const parts = await rowsOf<{ name: string }>({
          client: harness.own,
          query: `SELECT DISTINCT _part AS name FROM ${TABLE}`,
          params: {},
        });
        for (const { name } of parts) {
          await harness.own.command({ query: `ALTER TABLE ${TABLE} DROP PART '${name}'` });
        }
      },
    });
    const outcome = await driver.run();

    expect(harness.said).toContain("Late rows brought over: trace_summaries 3");
    expect(outcome).toMatchObject({ late: [], unchecked: [] });
    expect(await rowsOn("own")).toEqual(await rowsOn("shared"));
  }, 180_000);
});
