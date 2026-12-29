/**
 * @vitest-environment node
 * What the repair plans, when it refuses to write, and where it stops.
 * @see modules/data-retention/specs/stored-retention-repair.feature
 */
import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DataRetentionModule } from "../../app/data-retention.app.ts";
import {
  type MemoryRepairRows,
  MemoryStoredRetentionRepairRepository,
} from "../../repositories/memory/memory.stored-retention-repair.repository.ts";
import {
  repairArguments,
  StoredRetentionRepairTask,
} from "../../tasks/stored-retention-repair.task.ts";
import {
  type StoredRetentionRepairInput,
  type StoredRetentionRepairReport,
  StoredRetentionRepairService,
} from "../stored-retention-repair.service.ts";

const GIB = 1024 ** 3;
const PROJECT = "project-1";
const LIMIT = { maxMinutes: 5 };
const NO_ROW = "project-without-row";
const SETTING: ResolvedRetention = { traces: 371, scenarios: 91, experiments: 0 };

const stored = (fields: Partial<MemoryRepairRows> = {}): MemoryRepairRows => ({
  table: "stored_spans",
  partitionId: "202640",
  part: "part-1",
  projectId: PROJECT,
  retentionClass: null,
  retentionDays: 49,
  rows: 10,
  ...fields,
});

function harness({ rows = [stored()], isSwitchedOn = true } = {}) {
  const repository = MemoryStoredRetentionRepairRepository.create({ rows });
  const sleep = vi.fn(async () => undefined);
  const { logger, lines } = createTestLogger();
  const service = StoredRetentionRepairService.create({
    stored: repository,
    projects: {
      getResolvedForProjects: async ({ projectIds }) =>
        new Map(projectIds.filter((id) => id !== NO_ROW).map((id) => [id, SETTING])),
    },
    hold: { isSwitchedOn: async () => isSwitchedOn },
    sleep,
    logger,
  });
  const run = (input: Partial<StoredRetentionRepairInput> = {}) =>
    service.run({ apply: true, signal: new AbortController().signal, ...input });
  return { repository, run, sleep, lines };
}

const runTask = (report: StoredRetentionRepairReport) =>
  StoredRetentionRepairTask.create({
    repairs: createApiFixture<Pick<DataRetentionModule, "repairStoredRetention">>({
      repairStoredRetention: async () => report,
    }),
  }).run({ args: [], signal: new AbortController().signal });

const daysOf = ({ rows }: MemoryStoredRetentionRepairRepository) =>
  rows.map(({ retentionDays }) => retentionDays);

describe("given rows on 49 days of a project that keeps its traces for 371 days", () => {
  describe("when the repair runs without --apply", () => {
    /** @scenario "Without --apply nothing is written" */
    it("answers the short rows and what an update would write, and changes nothing", async () => {
      const { repository, run } = harness({
        rows: [stored(), stored({ part: "part-2", retentionDays: 371 }), stored({ rows: 5 })],
      });
      repository.tablesWithDeleteRule.add("stored_spans");

      await expect(run({ apply: false })).resolves.toEqual({
        applied: false,
        tablesWithDeleteRule: ["stored_spans"],
        partitions: [
          {
            table: "stored_spans",
            partitionId: "202640",
            shortRows: 15,
            parts: 1,
            rewriteBytes: GIB,
            leftRows: 15,
          },
        ],
        unread: [],
        skippedProjects: {},
      });
      expect(repository.raised).toEqual([]);
    });
  });

  describe("when the repair is applied twice", () => {
    it("leaves a partition with no short row alone the second time", async () => {
      const { repository, run } = harness();

      await expect(run()).resolves.toMatchObject({ partitions: [{ leftRows: 0 }] });
      await expect(run()).resolves.toMatchObject({ partitions: [] });
      expect(daysOf(repository)).toEqual([371]);
      expect(repository.raised).toHaveLength(1);
    });
  });

  describe("when the switch that holds rewrites is not known to be on", () => {
    /** @scenario "The repair is refused while members' rewrites are not held" */
    it("refuses and changes nothing", async () => {
      const { repository, run } = harness({ isSwitchedOn: false });

      await expect(run()).rejects.toThrow("operator switch is not on");
      expect(repository.raised).toEqual([]);
    });
  });

  describe("when every table has a delete rule", () => {
    /** @scenario "Nothing is repaired while every table has a delete rule" */
    it("refuses and changes nothing", async () => {
      const { repository, run } = harness();
      repository.tablesWithDeleteRule.add("stored_spans");

      await expect(run()).rejects.toThrow("Every table has a delete rule");
      expect(repository.raised).toEqual([]);
    });
  });

  describe("when it is applied for an organization with its own server", () => {
    /** @scenario "An organization's own server is repaired without the switch" */
    it("raises that server's rows with the switch off, and respects its delete rules", async () => {
      const { repository, run, lines } = harness({ isSwitchedOn: false });
      const own = MemoryStoredRetentionRepairRepository.create({
        rows: [stored(), stored({ table: "trace_labels" })],
      });
      own.tablesWithDeleteRule.add("trace_labels");
      repository.ownServers.set("organization-own", own);

      await run({ organizationId: "organization-own" });
      expect(daysOf(own)).toEqual([371, 49]);
      expect(repository.raised).toEqual([]);
      expect(lines).toContainEqual(expect.objectContaining({ tables: ["trace_labels"] }));
      await expect(
        run({ organizationId: "organization-own", tables: ["trace_labels"] }),
      ).rejects.toThrow("delete rule: trace_labels");
    });
  });

  describe("when a delete rule is put back while the repair runs", () => {
    /** @scenario "A delete rule put back during the repair stops it" */
    it("stops before it writes to that table", async () => {
      const { repository, run } = harness({ rows: [stored(), stored({ table: "trace_labels" })] });
      repository.onRaise = () => repository.tablesWithDeleteRule.add("trace_labels");

      await expect(run()).rejects.toThrow("delete rule: trace_labels");
      expect(repository.raised).toEqual([{ table: "stored_spans", partitionId: "202640" }]);
    });
  });

  describe("when a delete rule is put back while an update runs", () => {
    /** @scenario "A delete rule put back during an update fails the run" */
    it.each([
      ["still runs", false],
      ["has ended by then", true],
    ])("stops and says rows may be gone, when the update %s", async (_when, isDone) => {
      const { repository, run } = harness();
      repository.isUpdateDone = isDone;
      repository.onRaise = () => repository.tablesWithDeleteRule.add("stored_spans");

      await expect(run()).rejects.toThrow("so rows past their date may be gone");
      expect(repository.raised).toHaveLength(1);
    });
  });

  describe("when the run stops waiting for an update", () => {
    /** @scenario "A run that stops waiting names the update that may still run" */
    it.each([
      ["is cancelled while it waits", "wait"],
      ["gets no answer to the update it sent", "send"],
    ])("names the update and what to do about it, when it %s", async (_when, step) => {
      const { repository, run, sleep, lines } = harness();
      repository.isUpdateDone = false;
      const failure = new Error("made up reason");
      if (step === "wait") sleep.mockRejectedValueOnce(failure);
      else vi.spyOn(repository, "startRaise").mockRejectedValueOnce(failure);

      const error = await run().catch((thrown: unknown) => thrown);

      const sent = lines.findLine("info", "update sent");
      expect(sent).toMatchObject({
        table: "stored_spans",
        partitionId: "202640",
        updateId: expect.stringContaining("langwatch-retention-repair-"),
      });
      expect(error).toMatchObject({
        cause: failure,
        message: expect.stringContaining(
          `${String(sent?.updateId)} of stored_spans partition 202640: made up reason. It may still run`,
        ),
      });
    });
  });

  describe("when a replica does not answer", () => {
    /** @scenario "A replica that cannot be asked stops the repair" */
    it("refuses and changes nothing", async () => {
      const { repository, run } = harness();
      repository.unreachable = "No cluster reaches all 3 replicas";

      await expect(run()).rejects.toThrow("all 3 replicas");
      expect(repository.raised).toEqual([]);
    });
  });

  describe("when another update still runs on the table", () => {
    /** @scenario "An update still running on a table is not joined by another" */
    it("stops and names the table", async () => {
      const { repository, run } = harness();
      repository.runningOn.add("stored_spans");

      await expect(run()).rejects.toThrow("Another update still runs on stored_spans");
      expect(repository.raised).toEqual([]);
    });
  });

  describe("when ClickHouse cannot finish the update", () => {
    /** @scenario "An update that fails on a replica stops the repair" */
    it("stops with the table, the partition and the reason", async () => {
      const { repository, run } = harness();
      repository.failReason = "Memory limit exceeded";

      await expect(run()).rejects.toThrow(
        "stored_spans partition 202640: it cannot finish: Memory limit exceeded",
      );
    });
  });

  describe("when a short row is stored while the update runs", () => {
    /** @scenario "Rows stored below the setting while the update ran are raised once more" */
    it("updates the partition once more and answers what is still short", async () => {
      const { repository, run, lines } = harness();
      let stamped = 0;
      repository.onRaise = () => {
        stamped += 1;
        // Stored after the update reached the part, so it keeps its own days.
        const late = stored({
          part: `late-${stamped}`,
          projectId: `project-late-${stamped}`,
          rows: stamped,
        });
        repository.rows = [...repository.rows, late];
      };

      const report = await run();

      expect(report).toMatchObject({ partitions: [{ shortRows: 10, leftRows: 2 }] });
      await expect(runTask(report)).rejects.toThrow(
        "run the repair again: 1 partitions still hold short rows: stored_spans 202640",
      );
      expect(repository.raised).toHaveLength(2);
      expect(lines.findLine("warn", "still below their setting")).toMatchObject({ leftRows: 2 });
    });
  });
});

describe("given a replica's disk has 20 of 100 GiB free", () => {
  const disks = [{ name: "replica-2/default", freeBytes: 20 * GIB, totalBytes: 100 * GIB }];

  describe("when a partition's rewrite would leave less than 12% free", () => {
    /** @scenario "The repair stops before a disk gets too full" */
    it("waits for space, then stops with the disk named and keeps the partitions before it", async () => {
      const { repository, run, sleep } = harness({
        rows: [
          stored(),
          ...Array.from({ length: 9 }, (_, at) =>
            stored({ partitionId: "202641", part: `part-${at}` }),
          ),
        ],
      });
      repository.disks = disks;

      await expect(run()).rejects.toThrow("replica-2/default under 12% free");
      expect(repository.raised).toEqual([{ table: "stored_spans", partitionId: "202640" }]);
      expect(sleep).toHaveBeenCalledTimes(10);
      expect(daysOf(repository)[0]).toBe(371);
    });
  });
});

describe("given a partition with short rows of a project that has no project row", () => {
  describe("when the repair is applied", () => {
    /** @scenario "A project without a setting is skipped and named" */
    it("names that project with its rows and raises the others", async () => {
      const { repository, run } = harness({
        rows: [stored(), stored({ projectId: NO_ROW, rows: 7 })],
      });

      await expect(run()).resolves.toMatchObject({ skippedProjects: { [NO_ROW]: 7 } });
      expect(daysOf(repository)).toEqual([371, 49]);
    });
  });
});

describe("given a partition with more rows than one read may take", () => {
  const large = [
    stored(),
    stored({ part: "part-2" }),
    stored({ partitionId: "202641", part: "part-3" }),
  ];

  describe("when each of its parts can be read", () => {
    /** @scenario "A partition too large for one read is read part by part" */
    it("reads the parts there are after a merge, and raises their rows", async () => {
      const { repository, run } = harness({ rows: large });
      repository.rowLimit = 10;
      vi.spyOn(repository, "findParts").mockResolvedValueOnce([
        { part: "part-1", rewriteBytes: GIB },
        { part: "merged-away", rewriteBytes: GIB },
      ]);

      await expect(run()).resolves.toMatchObject({
        partitions: [{ partitionId: "202640", shortRows: 20, leftRows: 0 }, { shortRows: 10 }],
        unread: [],
      });
      expect(daysOf(repository)).toEqual([371, 371, 371]);
    });
  });

  describe("when a replica answers a part as empty before it has it", () => {
    it("reads that part again after a pause, and raises its rows", async () => {
      const { repository, run, sleep } = harness({ rows: large.slice(0, 2) });
      repository.rowLimit = 10;
      const countPartition = repository.countPartition.bind(repository);
      let hasPart = false;
      sleep.mockImplementation(async () => {
        hasPart = true;
      });
      vi.spyOn(repository, "countPartition").mockImplementation(async (input) =>
        input.part === "part-2" && !hasPart ? [] : countPartition(input),
      );

      await expect(run()).resolves.toMatchObject({ partitions: [{ shortRows: 20, leftRows: 0 }] });
      expect(daysOf(repository)).toEqual([371, 371]);
    });
  });

  describe("when one of its parts is too large as well", () => {
    /** @scenario "What could not be read is named and fails the run" */
    it("raises the other partitions, names this one and ends with an error", async () => {
      const { repository, run, lines } = harness({
        rows: [...large, stored({ part: "part-2", projectId: "project-2" })],
      });
      repository.rowLimit = 10;
      const unread = [{ table: "stored_spans", partitionId: "202640" }];

      const report = await run();

      expect(report).toMatchObject({ partitions: [{ partitionId: "202641" }], unread });
      expect(daysOf(repository)).toEqual([49, 49, 371, 49]);
      expect(lines.findLine("warn", "could not be read")).toMatchObject({ partitionId: "202640" });
      await expect(runTask(report)).rejects.toThrow(
        "run the repair again: 1 partitions were not read: stored_spans 202640",
      );
    });
  });
});

describe("given the repair's time is over", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const passTheLimit = () => vi.setSystemTime(Date.now() + LIMIT.maxMinutes * 60_000);

  /** @scenario "A run ends at its time limit" */
  it("begins no partition and names them, and leaves a running update", async () => {
    const { repository, run, sleep } = harness();

    await expect(run({ maxMinutes: 0 })).resolves.toMatchObject({
      partitions: [],
      unread: [{ table: "stored_spans", partitionId: "202640" }],
    });
    expect(repository.raised).toEqual([]);

    repository.isUpdateDone = false;
    sleep.mockImplementation(async () => {
      passTheLimit();
      return undefined;
    });
    await expect(run(LIMIT)).rejects.toThrow("still runs at the time limit");
    expect(repository.raised).toHaveLength(1);
  });

  it("names the event log's index once, and leaves its never-expiring rows for the next run", async () => {
    const table = "event_log_id_index";
    const { repository, run, lines } = harness({
      rows: [stored({ table, partitionId: "all", retentionClass: "traces" })],
    });

    await run({ apply: false });
    expect(lines.findLine("info", "by one more update")).toMatchObject({
      table,
      mostRewriteBytes: GIB,
      applied: false,
    });
    await expect(run({ maxMinutes: 0 })).resolves.toMatchObject({
      unread: [{ table, partitionId: "all" }],
    });
    expect(repository.indexKeptForever).toBe(0);
    await run();
    expect(repository.indexKeptForever).toBe(1);
  });

  it("reads no further part once the limit has passed, and names the partition", async () => {
    const { repository, run } = harness({ rows: [stored(), stored({ part: "part-2" })] });
    repository.rowLimit = 10;
    const countPartition = repository.countPartition.bind(repository);
    const read = vi.spyOn(repository, "countPartition").mockImplementation(async (input) => {
      if (input.part !== undefined) passTheLimit();
      return countPartition(input);
    });

    await expect(run(LIMIT)).resolves.toMatchObject({
      unread: [{ table: "stored_spans", partitionId: "202640" }],
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("waits no longer for a full disk once the limit has passed", async () => {
    const { repository, run, sleep } = harness();
    repository.disks = [{ name: "replica-1/default", freeBytes: GIB, totalBytes: 100 * GIB }];
    sleep.mockImplementation(async () => {
      passTheLimit();
      return undefined;
    });

    await expect(run(LIMIT)).resolves.toMatchObject({
      partitions: [{ shortRows: 10, leftRows: 10 }],
    });
    expect(repository.raised).toEqual([]);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("sends no further update once the limit has passed, and answers the rows left", async () => {
    const { repository, run } = harness();
    repository.findDisks = async () => {
      passTheLimit();
      return [{ name: "replica-1/default", freeBytes: 90 * GIB, totalBytes: 100 * GIB }];
    };

    await expect(run(LIMIT)).resolves.toMatchObject({
      partitions: [{ shortRows: 10, leftRows: 10 }],
    });
    expect(repository.raised).toEqual([]);
  });
});

describe("given the repair is run for one table and one partition", () => {
  /** @scenario "The repair can be kept to named tables and one partition" */
  it("writes to that partition only, and refuses a table it does not cover", async () => {
    const { repository, run } = harness({
      rows: [stored(), stored({ partitionId: "202641" }), stored({ table: "trace_labels" })],
    });

    await run({ tables: ["stored_spans"], partitionId: "202641" });
    expect(repository.raised).toEqual([{ table: "stored_spans", partitionId: "202641" }]);
    await expect(run({ tables: ["billable_events"] })).rejects.toThrow(
      "does not cover billable_events",
    );
    await expect(run({ tables: ["stored_spans"], partitionId: "20264" })).rejects.toThrow(
      "stored_spans holds no partition 20264",
    );
  });

  it("reads its flags, and asks for one table beside a partition", () => {
    expect(repairArguments([])).toEqual({ apply: false });
    expect(repairArguments(["--apply", "--table", "a", "--table", "b"])).toEqual({
      apply: true,
      tables: ["a", "b"],
    });
    expect(repairArguments(["--table", "a", "--partition", "202640"])).toEqual({
      apply: false,
      tables: ["a"],
      partitionId: "202640",
    });
    expect(() => repairArguments(["--partition", "202640"])).toThrow("exactly one --table");
    expect(repairArguments(["--organization", "organization-1"])).toEqual({
      apply: false,
      organizationId: "organization-1",
    });
    expect(() => repairArguments(["--organization", ""])).toThrow("needs an id");
    expect(repairArguments(["--minutes", "30"])).toEqual({ apply: false, maxMinutes: 30 });
    for (const minutes of ["soon", "0", "35792", "Infinity"]) {
      expect(() => repairArguments(["--minutes", minutes])).toThrow("above 0 and up to 35791");
    }
    expect(() => repairArguments(["--aply"])).toThrow("--aply");
  });
});
