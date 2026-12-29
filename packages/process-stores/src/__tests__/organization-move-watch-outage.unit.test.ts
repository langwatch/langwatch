/**
 * What a process does with its ClickHouse writes while Postgres cannot say which organizations
 * move, and what it logs. Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { OrganizationMoves, type OrganizationMoveState } from "@langwatch/clickhouse-client";
import type * as Observability from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrganizationMoveWatch } from "../organization-move-watch.ts";

const logged = vi.hoisted(() => [] as string[]);

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof Observability>();
  const at = (level: string) => (fields: unknown, message?: string) =>
    logged.push(`${level} ${message ?? String(fields)}`);
  return {
    ...actual,
    createLogger: () => ({ info: at("info"), warn: at("warn"), error: at("error") }),
  };
});

const PLACEMENT = "placement_free1";
const MINUTE_MS = 60_000;
const WHY = /^error ClickHouse writes wait: Postgres did not say in time/;
const GO_ON = /^info .* ClickHouse writes go on$/;

/** A process with these placements, a Postgres that a test stops, and the writes it stored. */
async function processOf({
  placements,
  answers = true,
}: {
  placements: readonly string[];
  answers?: boolean;
}) {
  const postgres = { answers };
  const read = vi.fn(async (): Promise<readonly OrganizationMoveState[]> => {
    if (!postgres.answers) throw new Error("Postgres does not answer");
    return placements.map((organizationId) => ({
      organizationId,
      number: 0,
      phase: "open",
      writeDatabase: null,
      writeRole: null,
      recordedLabel: null,
      members: [],
    }));
  });
  const moves = OrganizationMoves.create({
    staged: [],
    placements,
    routes: new Map(),
    whileHeld: "wait",
  });
  const watch = OrganizationMoveWatch.start({
    moves,
    records: { read, report: async () => undefined },
    processId: "api-1",
  });
  await watch?.firstLook();
  const stored: string[] = [];
  const write = (id: string) =>
    moves.write({
      request: { tenantId: "project_1", table: "notes", rows: [{ TenantId: "project_1" }] },
      organizationOf: async () => "org_1",
      run: async () => void stored.push(id),
    });
  return { postgres, read, write, stored, stop: () => watch?.stop() };
}

describe("given Postgres that does not answer", () => {
  let running: Awaited<ReturnType<typeof processOf>> | undefined;

  beforeEach(() => {
    logged.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });

  afterEach(() => {
    running?.stop();
    vi.useRealTimers();
  });

  /** @scenario "Postgres away for less than 5 minutes changes nothing for writes" */
  it("stores every write at once for as long as the last record is trusted", async () => {
    running = await processOf({ placements: [PLACEMENT] });
    running.postgres.answers = false;
    await vi.advanceTimersByTimeAsync(4 * MINUTE_MS);
    await running.write("1");
    running.postgres.answers = true;
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    await running.write("2");

    expect(running.stored).toEqual(["1", "2"]);
    expect(logged).toEqual([
      "warn The record of moving organizations was not read; keeping the last",
    ]);
  });

  /** @scenario "A log line says once why writes wait" */
  it("says once why writes wait, and stores them by itself when Postgres answers", async () => {
    running = await processOf({ placements: [PLACEMENT] });
    running.postgres.answers = false;
    await vi.advanceTimersByTimeAsync(20 * MINUTE_MS);
    const written = running.write("1");
    await vi.advanceTimersByTimeAsync(2_000);
    const whileAway = [...running.stored];
    running.postgres.answers = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await written;

    expect(whileAway).toEqual([]);
    expect(running.stored).toEqual(["1"]);
    expect(logged.slice(1)).toEqual([expect.stringMatching(WHY), expect.stringMatching(GO_ON)]);
  });

  /** @scenario "A log line says once why writes wait" */
  it("says so at once where the record was never read", async () => {
    running = await processOf({ placements: [PLACEMENT], answers: false });

    expect(logged.at(-1)).toMatch(WHY);
  });

  /** @scenario "A process without a route to a placement never reads the record" */
  it("changes nothing for a process without a route to a placement", async () => {
    running = await processOf({ placements: [], answers: false });
    await vi.advanceTimersByTimeAsync(20 * MINUTE_MS);
    await running.write("1");

    expect(running.stored).toEqual(["1"]);
    expect(running.read).not.toHaveBeenCalled();
    expect(logged).toEqual([]);
  });
});
