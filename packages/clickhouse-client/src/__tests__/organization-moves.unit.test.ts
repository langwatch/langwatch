/**
 * What a process does with the writes of an organization that moves between ClickHouse servers.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClickHouseWritesHeldError } from "../organizationMoveErrors.ts";
import { moveNameOf } from "../organizationMoveFence.ts";
import {
  OrganizationMoves,
  type OrganizationMovesOptions,
  type OrganizationMoveState,
} from "../organizationMoves.ts";
import type { InsertRequest } from "../query.ts";

const ORGANIZATION = "org_1";
const STAGED_URL = "https://u:p@managed:8443/langwatch";
const DATABASE = moveNameOf({ label: "acme", number: 1 });

const organizationOf = async (tenantId: string) =>
  tenantId.startsWith("project_1") ? ORGANIZATION : "org_other";

function movesOf(options: Partial<OrganizationMovesOptions> = {}) {
  const routes = new Map<string, string>();
  const moves = OrganizationMoves.create({
    staged: [{ organizationId: ORGANIZATION, label: "acme", url: STAGED_URL }],
    routes,
    whileHeld: "wait",
    ...options,
  });
  return { moves, routes };
}

function state(changes: Partial<OrganizationMoveState> = {}): OrganizationMoveState {
  return {
    organizationId: ORGANIZATION,
    number: 1,
    phase: "open",
    writeDatabase: DATABASE,
    writeRole: null,
    recordedLabel: null,
    ...changes,
  };
}

const held = state({ number: 2, phase: "held", writeDatabase: null });
const switched = state({ number: 3, writeDatabase: null, recordedLabel: "acme" });

function insertOf(tenantId = "project_1", rows = 1): InsertRequest {
  return {
    tenantId,
    table: "stored_spans",
    rows: Array.from({ length: rows }, () => ({ tenantId })),
  };
}

/** Records every request that reaches the server, and answers each with `answer`. */
function serverOf(answer: (request: InsertRequest) => Promise<void> = async () => undefined) {
  const sent: InsertRequest[] = [];
  const run = async (request: InsertRequest) => {
    sent.push(request);
    await answer(request);
  };
  return { sent, run };
}

/** What reaches the server of a followed organization outside a move: its flush is waited for. */
const stored = (request: InsertRequest) => ({ ...request, settings: { wait_for_async_insert: 1 } });

function refusalOf(message: string, code = "81"): Error {
  return Object.assign(new Error(message), { code });
}

const insertWith = (
  moves: OrganizationMoves,
  run: (request: InsertRequest) => Promise<void>,
  request = insertOf(),
) => moves.write({ request, organizationOf, run });

describe("given an organization that moves between servers", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when its move is prepared", () => {
    /** @scenario "A prepared organization's insert waits until its rows are stored" */
    it("sends the insert through the move's database and waits for its flush", async () => {
      const { moves } = movesOf();
      moves.follow({ states: [state()] });
      const { sent, run } = serverOf();

      await insertWith(moves, run, {
        ...insertOf(),
        settings: { async_insert: 1, wait_for_async_insert: 0 },
      });

      expect(sent).toEqual([
        expect.objectContaining({
          writeDatabase: DATABASE,
          settings: { async_insert: 1, wait_for_async_insert: 1 },
        }),
      ]);
    });

    it("sends another organization's insert as it is", async () => {
      const { moves } = movesOf();
      moves.follow({ states: [state()] });
      const { sent, run } = serverOf();
      const request = insertOf("project_2");

      await insertWith(moves, run, request);

      expect(sent).toEqual([request]);
    });

    /** @scenario "A prepared organization's statement that names the shared database is refused" */
    it.each([
      "ALTER TABLE langwatch.stored_spans DELETE WHERE TenantId = {tenantId:String}",
      "INSERT INTO `langwatch`.`stored_spans` SELECT * FROM stored_spans",
      "INSERT INTO stored_spans SELECT * FROM langwatch.stored_spans",
      'DELETE FROM "langwatch" . "stored_spans" WHERE TenantId = {tenantId:String}',
    ])("refuses %s before it is sent", async (sql) => {
      const { moves } = movesOf();
      moves.follow({ states: [state()] });
      const run = vi.fn(async () => undefined);

      const write = moves.write({
        request: { tenantId: "project_1", sql },
        organizationOf,
        run,
      });

      await expect(write).rejects.toThrow("names its database itself");
      expect(run).not.toHaveBeenCalled();
    });

    /** @scenario "A prepared organization's statement that names the shared database is refused" */
    it.each(["langwatch.stored_spans", "langwatch . stored_spans", '"langwatch"."stored_spans"'])(
      "refuses an insert into %s before it is sent",
      async (table) => {
        const { moves } = movesOf();
        moves.follow({ states: [state()] });
        const { sent, run } = serverOf();

        await expect(insertWith(moves, run, { ...insertOf(), table })).rejects.toThrow(
          "names its database itself",
        );
        expect(sent).toEqual([]);
      },
    );

    /** @scenario "A process reports a phase only when no write of an earlier phase still runs" */
    it("reports the earlier write until it has ended", async () => {
      const { moves } = movesOf();
      moves.follow({ states: [state({ number: 0, writeDatabase: null })] });
      let finish: () => void = () => undefined;
      const { run } = serverOf(() => new Promise<void>((resolve) => (finish = resolve)));
      const earlier = insertWith(moves, run);
      await vi.advanceTimersByTimeAsync(0);

      moves.follow({ states: [state()] });
      const whileRunning = moves.reports();
      finish();
      await earlier;

      expect(whileRunning).toEqual([{ organizationId: ORGANIZATION, number: 1, earlierWrites: 1 }]);
      expect(moves.reports()).toEqual([
        { organizationId: ORGANIZATION, number: 1, earlierWrites: 0 },
      ]);
    });

    /** @scenario "A missing table that is not of the move stays an error" */
    it("throws the failure of a missing table in another database", async () => {
      const { moves } = movesOf();
      moves.follow({ states: [state()] });
      const failure = refusalOf("Table langwatch.stored_spans does not exist", "60");

      const write = insertWith(moves, () => Promise.reject(failure));

      await expect(write).rejects.toBe(failure);
    });
  });

  describe("when its writes are held", () => {
    /** @scenario "A write of an API request waits for the switch and then runs once" */
    it("runs the insert once, after the switch", async () => {
      const { moves, routes } = movesOf();
      moves.follow({ states: [held] });
      const { sent, run } = serverOf();

      const write = insertWith(moves, run);
      await vi.advanceTimersByTimeAsync(10_000);
      const sentWhileHeld = sent.length;
      moves.follow({ states: [switched] });
      await write;

      expect(sentWhileHeld).toBe(0);
      expect(sent).toEqual([stored(insertOf())]);
      expect(routes.get(ORGANIZATION)).toBe(STAGED_URL);
    });

    /** @scenario "A write that waits too long is refused as one to try again" */
    it("refuses the write after its time, whatever the time of day does", async () => {
      const { moves } = movesOf();
      moves.follow({ states: [held] });
      const { sent, run } = serverOf();
      const outcome = insertWith(moves, run).then(
        () => "stored",
        (error: unknown) => error,
      );

      await vi.advanceTimersByTimeAsync(10_000);
      vi.setSystemTime(Date.now() + 3_600_000);
      await vi.advanceTimersByTimeAsync(7_000);
      const early = await Promise.race([outcome, Promise.resolve("waiting")]);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(early).toBe("waiting");
      expect(await outcome).toBeInstanceOf(ClickHouseWritesHeldError);
      expect(sent).toEqual([]);
    });

    /** @scenario "Waiting writes take a limited amount of memory" */
    it.each([
      { limit: { writes: 1 }, waiting: 1 },
      { limit: { rows: 10 }, waiting: 10 },
    ])("refuses one more write past $limit, and no other organization's", async (example) => {
      const { moves } = movesOf({ limits: example.limit });
      moves.follow({ states: [held] });
      const { sent, run } = serverOf();
      const first = insertWith(moves, run, insertOf("project_1", example.waiting));
      await vi.advanceTimersByTimeAsync(0);

      await expect(insertWith(moves, run)).rejects.toBeInstanceOf(ClickHouseWritesHeldError);
      await insertWith(moves, run, insertOf("project_2"));
      const sentWhileHeld = [...sent];
      moves.follow({ states: [switched] });
      await first;

      expect(sentWhileHeld).toEqual([insertOf("project_2")]);
    });

    /** @scenario "A caller that leaves gives up its waiting write" */
    it("ends the write of a caller that left, and gives its place to the next", async () => {
      const { moves } = movesOf({ limits: { writes: 1 } });
      moves.follow({ states: [held] });
      const { sent, run } = serverOf();
      const caller = new AbortController();
      const left = insertWith(moves, run, { ...insertOf(), signal: caller.signal });
      const outcome = left.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      caller.abort();
      const ended = await outcome;
      const next = insertWith(moves, run);
      moves.follow({ states: [switched] });
      await next;

      expect(ended).toMatchObject({ name: "AbortError" });
      expect(sent).toHaveLength(1);
    });

    it("refuses a worker's write at once, as a planned wait", async () => {
      const { moves } = movesOf({ whileHeld: "refuse" });
      moves.follow({ states: [held] });
      const { sent, run } = serverOf();

      await expect(insertWith(moves, run)).rejects.toMatchObject({
        name: "ClickHouseWritesHeldError",
        waiting: true,
      });
      expect(sent).toEqual([]);
    });
  });

  describe("when this process has not read the record for a long time", () => {
    /** @scenario "A process that no longer hears of the moves holds the writes no fence can refuse" */
    it("holds writes to the server's own database, and lets a fenced one try", async () => {
      const { moves } = movesOf({ whileHeld: "refuse" });
      const { sent, run } = serverOf();
      moves.follow({ states: [state({ number: 0, writeDatabase: null })] });

      await vi.advanceTimersByTimeAsync(4 * 60_000);
      await insertWith(moves, run);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      await expect(insertWith(moves, run)).rejects.toBeInstanceOf(ClickHouseWritesHeldError);
      await insertWith(moves, run, insertOf("project_2"));
      const sentWhileSilent = sent.length;
      moves.follow({ states: [state()] });
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      await insertWith(moves, run);

      expect(sentWhileSilent).toBe(2);
      expect(sent.at(-1)).toMatchObject({ writeDatabase: DATABASE });
    });
  });

  describe("when the server closed before this process read it", () => {
    it.each([
      { code: "81", message: `Database ${DATABASE} does not exist. (UNKNOWN_DATABASE)` },
      { code: "60", message: `Table ${DATABASE}.stored_spans (05a9) does not exist.` },
    ])("waits on code $code, sends nothing more to the closed one, and runs once", async (each) => {
      const { moves } = movesOf();
      moves.follow({ states: [state()] });
      const { sent, run } = serverOf((request) =>
        request.writeDatabase === DATABASE
          ? Promise.reject(refusalOf(each.message, each.code))
          : Promise.resolve(),
      );

      const first = insertWith(moves, run);
      await vi.advanceTimersByTimeAsync(0);
      const second = insertWith(moves, run);
      await vi.advanceTimersByTimeAsync(1_000);
      const refused = sent.length;
      moves.follow({ states: [held] });
      await vi.advanceTimersByTimeAsync(1_000);
      moves.follow({ states: [switched] });
      await Promise.all([first, second]);

      expect(refused).toBe(1);
      expect(sent.slice(1)).toEqual([stored(insertOf()), stored(insertOf())]);
    });
  });

  describe("when it moves away from a managed server", () => {
    const ROLE = moveNameOf({ label: "acme", number: 5 });
    const RETURN_ROLE = `${ROLE}_return`;
    const prepared = state({ number: 5, writeDatabase: null, writeRole: ROLE });
    const direct = state({ number: 4, writeDatabase: null });

    it("names the move's role on the write and waits for its flush", async () => {
      const { moves } = movesOf();
      moves.follow({ states: [prepared] });
      const { sent, run } = serverOf();

      await insertWith(moves, run);

      expect(sent).toEqual([
        expect.objectContaining({ writeRole: ROLE, settings: { wait_for_async_insert: 1 } }),
      ]);
    });

    /** @scenario "A write that names no role is refused by the managed server and waits" */
    it.each([
      { following: direct, code: "497", message: "app: Not enough privileges" },
      { following: prepared, code: "497", message: "app: Not enough privileges" },
      { following: prepared, code: "511", message: `There is no role \`${ROLE}\`` },
    ])("runs a write refused with $code once, after the record moved on", async (each) => {
      const { moves } = movesOf();
      moves.follow({ states: [each.following] });
      const { sent, run } = serverOf((request) =>
        request.writeRole === RETURN_ROLE
          ? Promise.resolve()
          : Promise.reject(refusalOf(each.message, each.code)),
      );

      const write = insertWith(moves, run);
      await vi.advanceTimersByTimeAsync(250);
      moves.follow({ states: [state({ number: 6, phase: "held", writeDatabase: null })] });
      await vi.advanceTimersByTimeAsync(5_000);
      moves.follow({ states: [state({ number: 7, writeDatabase: null, writeRole: RETURN_ROLE })] });
      await write;

      expect(sent.map(({ writeRole }) => writeRole)).toEqual([
        each.following.writeRole ?? undefined,
        RETURN_ROLE,
      ]);
    });

    /** @scenario "A right that is missing for another reason stays an error" */
    it("throws a denied right once the record is read again and has not changed", async () => {
      const { moves } = movesOf({ whileHeld: "refuse" });
      moves.follow({ states: [direct] });
      const failure = refusalOf("app: Not enough privileges", "497");

      const write = insertWith(moves, () => Promise.reject(failure));
      const outcome = write.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(250);
      moves.follow({ states: [direct] });

      expect(await outcome).toBe(failure);
    });
  });

  describe("when the record changes", () => {
    /** @scenario "A process follows a recorded move without a restart" */
    it("adds the staged route for the recorded label and removes it with the label", () => {
      const { moves, routes } = movesOf();

      moves.follow({ states: [switched] });
      const afterSwitch = routes.get(ORGANIZATION);
      moves.follow({ states: [{ ...switched, number: 4, recordedLabel: null }] });

      expect(afterSwitch).toBe(STAGED_URL);
      expect(routes.has(ORGANIZATION)).toBe(false);
    });

    it("ignores an answer older than the one it follows", () => {
      const { moves, routes } = movesOf();

      moves.follow({ states: [switched] });
      moves.follow({ states: [state()] });

      expect(routes.get(ORGANIZATION)).toBe(STAGED_URL);
    });

    it("never touches an organization that has a live route", () => {
      const routes = new Map([[ORGANIZATION, "https://live:8443/langwatch"]]);
      const moves = OrganizationMoves.create({
        staged: [{ organizationId: ORGANIZATION, label: "acme", url: STAGED_URL }],
        routes,
        whileHeld: "wait",
      });

      moves.follow({ states: [state()] });

      expect(moves.organizationIds()).toEqual([]);
      expect(routes.get(ORGANIZATION)).toBe("https://live:8443/langwatch");
    });
  });

  describe("when the record was never read", () => {
    it("refuses its write as a planned wait and runs every other organization's", async () => {
      const { moves } = movesOf({ whileHeld: "refuse" });
      const { sent, run } = serverOf();

      await expect(insertWith(moves, run)).rejects.toMatchObject({
        name: "ClickHouseWritesHeldError",
        waiting: true,
      });
      await insertWith(moves, run, insertOf("project_2"));

      expect(sent).toEqual([insertOf("project_2")]);
      expect(moves.reports()).toEqual([]);
    });
  });
});
