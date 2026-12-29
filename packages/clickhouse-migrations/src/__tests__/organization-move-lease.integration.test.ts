/** @vitest-environment node */

/**
 * What ends a move's copy, holds it back or refuses it: the upgrade lease, a server's memory and
 * the label the organization is recorded under.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { messageOf, rowsOf } from "../organization-copy.replicas.ts";
import {
  A_TABLE_OF_EACH_KIND,
  copyWith,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const NOT_BEGUN = { phase: "open", writeDatabase: null, recordedLabel: null, copiedSince: null };

/** Makes the next insert into trace_summaries take a second for each row, as a large one takes. */
function slowDown({ client }: { client: ClickHouseClient }): void {
  const send = client.command.bind(client);
  const spy = vi.spyOn(client, "command").mockImplementation((command) => {
    if (!/^INSERT INTO \S*trace_summaries\W/.test(command.query)) return send(command);
    spy.mockRestore();
    return send({
      ...command,
      query: `${command.query} AND sleepEachRow(1) = 0`,
      clickhouse_settings: {
        ...command.clickhouse_settings,
        function_sleep_max_microseconds_per_block: "0",
      },
    });
  });
}

/** How many inserts of a copy into trace_summaries run on the server now. */
async function slowInserts({ client }: { client: ClickHouseClient }): Promise<number> {
  const found = await rowsOf<{ query_id: string }>({
    client,
    query: `SELECT query_id FROM system.processes WHERE is_initial_query
      AND startsWith(query_id, 'langwatch-copy-') AND position(query, 'sleepEachRow(1)') > 0
      AND position(query, currentDatabase()) > 0`,
    params: {},
  });
  return found.length;
}

describe.skipIf(!HAS_CLICKHOUSE)("given a move that has to stop or wait", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    await harness.add({ into: harness.shared, trace: "t1" });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** @scenario "A full copy ends when its move loses the upgrade lease" */
  it("ends the insert that runs, and begins nothing after it", async () => {
    await harness.shared.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT 'project_a', toString(number), at, at, at
        FROM (SELECT number, now64(3) - toIntervalHour(2) AS at FROM numbers(120))`,
    });
    slowDown({ client: harness.own });
    const lease = new AbortController();
    const driver = await harness.driver({ direction: "out", signal: lease.signal });
    const run = driver.run().then(
      () => "it ran to its end",
      (error: unknown) => messageOf(error),
    );
    await vi.waitFor(async () => expect(await slowInserts({ client: harness.own })).toBe(1), {
      timeout: 60_000,
      interval: 100,
    });

    const sent = vi.spyOn(harness.own, "command");
    const lostAt = performance.now();
    lease.abort(new Error("another run took it"));
    expect(await run).toContain("the upgrade lease was lost");

    // The insert had two minutes to go.
    expect(performance.now() - lostAt).toBeLessThan(30_000);
    expect(await slowInserts({ client: harness.own })).toBe(0);
    const begun = sent.mock.calls.map(([{ query }]) => query.split(" ").slice(0, 2).join(" "));
    expect(new Set(begun)).toEqual(new Set(["KILL QUERY"]));
    expect(await harness.ledger.read()).toMatchObject(NOT_BEGUN);
  }, 180_000);

  /** @scenario "A move waits for memory before each delta and never while writes wait" */
  it("asks for the servers' memory before each delta, and not from the hold to the switch", async () => {
    const seen: string[] = [];
    const driver = await harness.driver({
      direction: "out",
      memory: {
        assertReadable: async () => void seen.push("readable"),
        untilRoom: async () => void seen.push("memory"),
      },
      afterStep: async (step) => void seen.push(step),
      copyOf: ({ request, copy }) =>
        copyWith({
          moveCopy: copy,
          copy: (hooks) => {
            seen.push(request.kind);
            return copy.copy(hooks);
          },
        }),
    });

    await driver.run();

    expect(seen[0]).toBe("readable");
    expect(seen.slice(seen.indexOf("full"), seen.indexOf("copied"))).toContain("memory");
    const deltas = seen.flatMap((what, index) => (what === "delta" ? [seen[index - 1]] : []));
    expect(new Set(deltas)).toEqual(new Set(["memory"]));
    expect(seen.slice(seen.indexOf("held"), seen.indexOf("switched"))).not.toContain("memory");
  }, 180_000);

  /** @scenario "A server that does not say what memory it uses stops the move" */
  it("copies nothing where a server does not say what memory it uses", async () => {
    const unread = async () => Promise.reject(new Error("r1 does not say how much memory it uses"));
    const driver = await harness.driver({
      direction: "out",
      memory: { assertReadable: unread, untilRoom: unread },
    });

    await expect(driver.run()).rejects.toThrow("r1 does not say how much memory it uses");
    expect(await harness.tracesOn(harness.own)).toEqual([]);
    expect(await harness.ledger.read()).toMatchObject(NOT_BEGUN);
  }, 60_000);

  /** @scenario "An organization recorded under another label is not moved" */
  it.each(["out", "back"] as const)(
    "neither plans nor moves %s an organization that a third server serves",
    async (direction) => {
      await harness.ledger.flip({ number: 0, preparedNumber: 0, label: "globex", goneAfterMs: 0 });
      const driver = await harness.driver({ direction });
      const refusal = "the organization is served by the server labelled globex, not acme";

      await expect(driver.estimate()).rejects.toThrow(refusal);
      await expect(driver.run()).rejects.toThrow(refusal);
      expect(await harness.tracesOn(harness.own)).toEqual([]);
      expect(await harness.ledger.read()).toMatchObject({ recordedLabel: "globex" });
    },
    60_000,
  );
});
