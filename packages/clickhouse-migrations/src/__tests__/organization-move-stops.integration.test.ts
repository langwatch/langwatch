/** @vitest-environment node */

/**
 * What a move leaves when its driver stops or refuses at any step before the switch.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { setTimeout as pause } from "node:timers/promises";

import type { ClickHouseClient } from "@clickhouse/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { messageOf, rowsOf } from "../organization-copy.replicas.ts";
import { describeEstimate, type MoveStep } from "../organization-move.ts";
import { neverAnswer } from "./support/never-answer.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const BEFORE_THE_SWITCH: readonly MoveStep[] = ["prepared", "held", "closed", "last copy"];
const SERVED_AS_BEFORE = {
  phase: "open",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
};

/** Lets the next insert of a copy hang until its caller gives up on it. */
function hangOnce({
  client,
  onEnd,
}: {
  client: ClickHouseClient;
  onEnd: (serverLimit: unknown) => void;
}): void {
  const send = client.command.bind(client);
  const spy = vi.spyOn(client, "command").mockImplementation((command) => {
    if (!command.query.startsWith("INSERT")) return send(command);
    spy.mockRestore();
    return new Promise((_resolve, reject) => {
      command.abort_signal?.addEventListener("abort", () => {
        onEnd(command.clickhouse_settings?.max_execution_time);
        reject(new Error("The user aborted a request."));
      });
    });
  });
}

/** Adds a row once writes stop for the first time, so the hold has one to copy. */
function writeAtFirstHold(harness: MoveHarness): (step: MoveStep) => Promise<void> {
  let isWritten = false;
  return async (step: MoveStep) => {
    if (step !== "held" || isWritten) return;
    isWritten = true;
    await harness.add({ into: harness.shared, trace: "t2" });
  };
}

/** Lets a process begin to serve in the first hold, and counts the holds. */
function beginInFirstHold(harness: MoveHarness): {
  holds: () => number;
  afterStep: (step: MoveStep) => Promise<void>;
} {
  let held = 0;
  return {
    holds: () => held,
    afterStep: async (step) => {
      if (step !== "held") return;
      held += 1;
      if (held > 1) return;
      harness.ledger.began = [
        { processId: "api-8", role: "api", image: "new", state: "behind", silentForMs: 0 },
      ];
    },
  };
}

describe.skipIf(!HAS_CLICKHOUSE)("given a move whose driver stops", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    await harness.add({ into: harness.shared, trace: "t1" });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** @scenario "A move that stopped can be continued" */
  it("goes on from every step, and the new server has every row once", async () => {
    for (const step of ["copied", ...BEFORE_THE_SWITCH] as const) {
      await harness.dieAfter({ direction: "out", step });
      await harness.add({ into: harness.shared, trace: `after ${step}` });
    }
    await harness.dieAfter({ direction: "out", step: "switched" });
    const driver = await harness.driver({ direction: "out" });
    const { late, isLateWatched } = await driver.run();

    expect({ late, isLateWatched }).toEqual({ late: [], isLateWatched: true });
    expect(await harness.tracesOn(harness.own)).toEqual([
      "after closed",
      "after copied",
      "after held",
      "after last copy",
      "after prepared",
      "t1",
    ]);
    expect(harness.said.filter((line) => line.startsWith("Full copy"))).toHaveLength(1);
    expect(await harness.ledger.read()).toMatchObject({ phase: "open", recordedLabel: "acme" });
    expect(await harness.moveDatabases()).toEqual([]);
  }, 280_000);

  /** @scenario "A move that stopped before the flip can be undone" */
  it("is undone from every step before the switch, and leaves no database", async () => {
    const found: unknown[] = [];
    for (const step of BEFORE_THE_SWITCH) {
      await harness.dieAfter({ direction: "out", step });
      await (await harness.driver({ direction: "out" })).undo({ note: "undone" });
      found.push([await harness.ledger.read(), await harness.moveDatabases()]);
    }

    const undone = [expect.objectContaining(SERVED_AS_BEFORE), []];
    expect(found).toEqual(BEFORE_THE_SWITCH.map(() => undone));
  }, 280_000);

  /** @scenario "A driver that fails during the hold undoes it" */
  it("opens the organization where it was when the last copy fails, and says why", async () => {
    const driver = await harness.driver({
      direction: "out",
      afterStep: writeAtFirstHold(harness),
      copyOf: ({ request, copy }) => ({
        plan: () => copy.plan(),
        dropHelperTables: () => copy.dropHelperTables(),
        copy: (hooks) =>
          request.kind === "last"
            ? Promise.reject(new Error("the disk is full"))
            : copy.copy(hooks),
      }),
    });

    await expect(driver.run()).rejects.toThrow("the disk is full");
    expect(await harness.ledger.read()).toMatchObject({
      ...SERVED_AS_BEFORE,
      note: "the disk is full",
    });
    expect(harness.said.at(-1)).toBe("Opened again on the server it was on");
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);

  /** @scenario "A hold that reaches its longest time is tried again later" */
  it("opens the old server at the limit, takes writes there, and switches with the next hold", async () => {
    let holds = 0;
    const driver = await harness.driver({
      direction: "out",
      timing: { maxHoldMs: 8_000, holdAgainAfterMs: 2_000 },
      afterStep: async (step) => {
        if (step !== "closed") return;
        holds += 1;
        if (holds === 1) await pause(8_500);
      },
    });
    const opened = harness.saidThat(/hold reached its limit of 8\.0 s/);
    const moving = driver.run();
    await opened;
    await vi.waitFor(
      async () => expect(await harness.ledger.read()).toMatchObject(SERVED_AS_BEFORE),
      {
        timeout: 10_000,
      },
    );
    await harness.add({ into: harness.shared, trace: "between" });
    await moving;

    expect(holds).toBeGreaterThan(1);
    expect(await harness.tracesOn(harness.own)).toEqual(["between", "t1"]);
    expect(await harness.ledger.read()).toMatchObject({ phase: "open", recordedLabel: "acme" });
  }, 180_000);

  /** @scenario "A move is not prepared while a live process does not follow it" */
  it("names a live process that does not follow, and prepares nothing", async () => {
    harness.ledger.behind = [
      { processId: "api-7", role: "api", image: "old", state: "behind", silentForMs: 0 },
    ];
    const driver = await harness.driver({ direction: "out", timing: { followWithinMs: 300 } });

    await expect(driver.run()).rejects.toThrow("do not follow the move: api-7 (old, behind)");
    expect(await harness.ledger.read()).toMatchObject(SERVED_AS_BEFORE);
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);

  /** @scenario "A process that begins to serve during the hold is waited for" */
  it("opens the old server again for a process that began since, then switches", async () => {
    const { holds, afterStep } = beginInFirstHold(harness);
    const driver = await harness.driver({
      direction: "out",
      timing: { holdAgainAfterMs: 100 },
      afterStep,
    });

    await driver.run();

    expect(holds()).toBe(2);
    expect(harness.said).toContainEqual(
      expect.stringMatching(/tries again: .*do not follow the move: api-8 \(new, behind\)/),
    );
    expect(await harness.ledger.read()).toMatchObject({ phase: "open", recordedLabel: "acme" });
  }, 180_000);

  /** @scenario "A move that may not read what it needs changes nothing" */
  it("stops before the copy where a system table is refused, and names it", async () => {
    const ownAs = await harness.administratorWithout({ table: "system.replication_queue" });
    const driver = await harness.driver({ direction: "out", ownAs });

    const refusal =
      /the new server: A move reads .*system\.replication_queue and cannot: .*privileges/;
    await expect(driver.estimate()).rejects.toThrow(refusal);
    await expect(driver.run()).rejects.toThrow(refusal);
    expect(await harness.ledger.read()).toMatchObject({ number: 0, copiedSince: null });
    expect(await harness.tracesOn(harness.own)).toEqual([]);
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);

  /** @scenario "A dry run says how long writes would wait" */
  it("estimates the hold and writes nothing", async () => {
    const estimate = await (await harness.driver({ direction: "out" })).estimate();

    expect(describeEstimate(estimate)).toMatch(
      /^Writes are expected to wait .* of the 10\.5 s.*the time to write is not in it$/,
    );
    expect(estimate.parts["finding what changed"]).toBeGreaterThan(0);
    expect(await harness.ledger.read()).toMatchObject({ number: 0, copiedSince: null });
    expect(await harness.moveDatabases()).toEqual([]);
    expect(await harness.tracesOn(harness.own)).toEqual([]);
  }, 180_000);

  /** @scenario "A sum that gets its first row just before the hold is moved" */
  it("holds once more for a sum that had no row at the last delta", async () => {
    let isAdded = false;
    const driver = await harness.driver({
      direction: "out",
      timing: { holdAgainAfterMs: 100 },
      afterStep: async (step) => {
        if (step !== "held" || isAdded) return;
        isAdded = true;
        await harness.shared.command({
          query:
            "INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount) SELECT 'project_a', toStartOfHour(now64(3)), 'gpt', 'llm', 4",
        });
      },
    });

    await driver.run();

    expect(
      await rowsOf<{ spans: number }>({
        client: harness.own,
        query: "SELECT toUInt32(sum(SpanCount)) AS spans FROM trace_analytics_rollup",
        params: {},
      }),
    ).toEqual([{ spans: 4 }]);
  }, 180_000);

  /** @scenario "An insert that hangs during the hold opens the writes again soon" */
  it("gives up on one insert of the last copy, opens the writes and tries again", async () => {
    const waited: { ms: number; serverLimit: unknown }[] = [];
    let closedAt = 0;
    const write = writeAtFirstHold(harness);
    const driver = await harness.driver({
      direction: "out",
      timing: { statementWithinMs: 500, holdAgainAfterMs: 100 },
      afterStep: async (step) => {
        await write(step);
        if (step !== "closed" || closedAt > 0) return;
        closedAt = performance.now();
        hangOnce({
          client: harness.own,
          onEnd: (serverLimit) => waited.push({ ms: performance.now() - closedAt, serverLimit }),
        });
      },
    });

    const { late } = await driver.run();

    expect(late).toEqual([]);
    expect(waited).toEqual([{ ms: expect.any(Number), serverLimit: 0.5 }]);
    expect(waited[0]?.ms).toBeLessThan(5_000);
    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Writes run again on the old server.* did not end within 0\.5 s$/),
    );
    expect(await harness.tracesOn(harness.own)).toEqual(["t1", "t2"]);
  }, 280_000);

  /** @scenario "A long delete that began just before the hold opens the writes again soon" */
  it("waits for a delete that still runs only briefly, and repeats it before the next hold", async () => {
    await harness.add({ into: harness.shared, trace: "t2" });
    let isBegun = false;
    const driver = await harness.driver({
      direction: "out",
      timing: { statementWithinMs: 500, holdAgainAfterMs: 100 },
      afterStep: async (step) => {
        if (step !== "held" || isBegun) return;
        isBegun = true;
        await harness.shared.command({ query: "SYSTEM STOP MERGES trace_summaries" });
        await harness.remove({ from: harness.shared, trace: "t2" });
      },
    });
    const opened = harness.saidThat(/^Writes run again on the old server.* still run on /);
    const moving = driver.run();
    await opened;
    await harness.shared.command({ query: "SYSTEM START MERGES trace_summaries" });
    await moving;

    expect(harness.said.join()).not.toContain("reached its limit");
    expect(await harness.tracesOn(harness.own)).toEqual(["t1"]);
  }, 280_000);

  /** @scenario "Work that hangs during the hold ends with the hold" */
  it("stops waiting for the last copy once the hold is over, and lets it send nothing more", async () => {
    const afterwards: Promise<string>[] = [];
    const driver = await harness.driver({
      direction: "out",
      timing: { maxHoldMs: 8_000, holdAgainAfterMs: 100 },
      afterStep: writeAtFirstHold(harness),
      copyOf: ({ request, copy }) => {
        const { limit } = request;
        if (limit === undefined || afterwards.length > 0) return copy;
        const hung = new Promise<never>((_resolve, reject) => {
          limit.signal.addEventListener("abort", () => {
            const ended = copy.copy().then(() => "copied", messageOf);
            afterwards.push(ended);
            void ended.then(() => reject(new Error("over")));
          });
        });
        return {
          plan: () => copy.plan(),
          copy: () => hung,
          dropHelperTables: () => copy.dropHelperTables(),
        };
      },
    });

    await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Writes run again on the old server.* reached its limit of 8\.0 s$/),
    );
    expect(await Promise.all(afterwards)).toEqual([
      expect.stringMatching(/^Copying \w+ failed: the hold reached its limit/),
    ]);
  }, 280_000);

  /** @scenario "Closing the old server ends with the hold" */
  it("opens the writes at the limit when the drop never answers, and switches later", async () => {
    let isHung = false;
    const driver = await harness.driver({
      direction: "out",
      timing: { maxHoldMs: 8_000, holdAgainAfterMs: 100 },
      afterStep: async (step) => {
        if (step !== "held" || isHung) return;
        isHung = true;
        neverAnswer({ client: harness.shared, begins: "DROP DATABASE" });
      },
    });

    await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Writes run again on the old server.* reached its limit of 8\.0 s$/),
    );
    expect(await harness.tracesOn(harness.own)).toEqual(["t1"]);
  }, 280_000);

  /** @scenario "A move that loses the upgrade lease stops" */
  it.each<MoveStep>(["copied", "prepared", "held", "closed", "last copy"])(
    "switches nothing once the lease is lost after %s",
    async (lostAfter) => {
      const lease = new AbortController();
      const driver = await harness.driver({
        direction: "out",
        signal: lease.signal,
        afterStep: async (step) => {
          if (step === lostAfter) lease.abort(new Error("another run took it"));
        },
      });

      await expect(driver.run()).rejects.toThrow("the upgrade lease was lost");
      expect(await harness.ledger.read()).toMatchObject(SERVED_AS_BEFORE);
      expect(await harness.moveDatabases()).toEqual([]);
    },
    180_000,
  );

  /** @scenario "A hold that is expected to take too long is refused" */
  it("begins no hold that is expected to take longer than it may", async () => {
    const steps: MoveStep[] = [];
    const driver = await harness.driver({
      direction: "out",
      timing: { maxHoldMs: 1_000 },
      afterStep: async (step) => void steps.push(step),
    });

    await expect(driver.run()).rejects.toThrow(/the hold would take about .* over the 0\.7 s/);
    expect(steps).toEqual(["copied", "prepared"]);
    expect(await harness.ledger.read()).toMatchObject(SERVED_AS_BEFORE);
  }, 180_000);
});
