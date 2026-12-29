/** Spec: packages/eventing/specs/history-command.feature */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Command, CommandHandler } from "../../commands/command.ts";
import { defineCommandSchema } from "../../commands/commandSchema.ts";
import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import { MemoryEventing } from "../../services/__tests__/memoryEventing.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventUtils } from "../../utils/event.utils.ts";

const TENANT = "project-1";
const SCORED = "test.scored";
const scoredSchema = testEventSchema(SCORED, z.object({ points: z.number() }));
type Scored = z.infer<typeof scoredSchema>;

const scoresSchema = z.object({
  tenantId: z.string(),
  batchId: z.string(),
  occurredAt: z.number(),
  scores: z.array(z.object({ game: z.string(), key: z.string(), points: z.number() })),
});
type Scores = z.infer<typeof scoresSchema>;

class RecordScoresCommand implements CommandHandler<Command<Scores>, Scored> {
  static readonly schema = defineCommandSchema("test.scores.record", scoresSchema);

  static getAggregateId(payload: Scores): string {
    return payload.batchId;
  }

  async handle({ tenantId, data }: Command<Scores>): Promise<Scored[]> {
    return data.scores.map(({ game, key, points }) =>
      EventUtils.createEvent<Scored>({
        aggregateType: "trace",
        aggregateId: game,
        tenantId: createTenantId(tenantId),
        type: SCORED,
        version: "2026-01-01",
        data: { points },
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${tenantId}:${game}:${key}`,
      }),
    );
  }
}

/** A pipeline over memory stores, whose jobs wait for the queue to be drained. */
function worker({
  coalesceMaxBatch,
  keyed = false,
  whileFolding,
}: { coalesceMaxBatch?: number; keyed?: boolean; whileFolding?: () => void } = {}) {
  const eventing = MemoryEventing.createStepped();
  const totals = new Map<string, number>();
  const rows = new Map<string, number>();
  const added: number[] = [];
  const writes: string[] = [];
  const told: string[] = [];
  const uncached: string[] = [];
  const refusals = new Map<string, number>();
  const tokens = new Set<string>();
  const duringWrites: (() => Promise<void>)[] = [];
  const refusedGames = new Set<string>();
  const unseenKeys = new Set<string>();
  const readEvents = eventing.log.getEvents.bind(eventing.log);
  vi.spyOn(eventing.log, "getEvents").mockImplementation(async (request) =>
    (await readEvents(request)).filter(
      ({ idempotencyKey }) => !unseenKeys.has(idempotencyKey ?? ""),
    ),
  );
  const write = (store: string) => {
    const passing = refusals.get(store);
    if (passing === 0) {
      refusals.delete(store);
      throw new Error(`${store} is unreachable`);
    }
    if (passing) refusals.set(store, passing - 1);
    writes.push(store);
  };
  const pipeline = eventing.runtime.register(
    definePipeline({ name: "scores", aggregate: defineAggregate({ type: "trace" }) })
      .withEvents([scoredSchema])
      .withEventAdmission(async ({ events }) =>
        events.filter(({ aggregateId }) => !refusedGames.has(aggregateId)),
      )
      .withCommand("recordScores", RecordScoresCommand)
      .withCommand("importScores", RecordScoresCommand, {
        history: true,
        ...(coalesceMaxBatch && { coalesceMaxBatch }),
      })
      .withClickHouseFoldProjection({
        name: "total",
        LastEventOccurredAtKey: "LastEventOccurredAt",
        version: "2026-01-01",
        eventTypes: [SCORED],
        ...(keyed && { key: () => "every game" }),
        init: () => ({ points: 0 }),
        apply: (state: { points: number }, event) => {
          whileFolding?.();
          return { points: state.points + event.data.points };
        },
        store: {
          get: async (game) => {
            const points = totals.get(game);
            return points === undefined ? { kind: "empty" } : { kind: "folded", state: { points } };
          },
          store: async ({ points }, { aggregateId }) => {
            write("total");
            totals.set(String(aggregateId), points);
          },
          storeBatch: async (entries) => {
            for (const during of duringWrites.splice(0)) await during();
            write("total");
            for (const { state, context } of entries) {
              totals.set(String(context.aggregateId), state.points);
              if (context.leavesNoCopy) uncached.push(String(context.aggregateId));
            }
          },
        },
      })
      .withClickHouseMapProjection({
        name: "rows",
        eventTypes: [SCORED],
        map: ({ id, data }: Scored) => ({ id, points: data.points }),
        store: {
          append: async ({ id, points }) => {
            write("rows");
            rows.set(id, points);
          },
          bulkAppend: async (records) => {
            write("rows");
            for (const { id, points } of records) rows.set(id, points);
          },
        },
      })
      .withClickHouseMapProjection({
        name: "sums",
        eventTypes: [SCORED],
        map: ({ data }: Scored) => data.points,
        store: {
          addsUp: true,
          append: async (points) => {
            write("sums");
            added.push(points);
          },
          bulkAppend: async (points, { deduplicationToken }) => {
            write("sums");
            if (deduplicationToken !== undefined && tokens.has(deduplicationToken)) return;
            if (deduplicationToken !== undefined) tokens.add(deduplicationToken);
            added.push(...points);
          },
        },
      })
      .withEventSubscriber("tell", {
        events: [SCORED],
        handler: async ({ aggregateId }) => {
          told.push(String(aggregateId));
        },
      })
      .build(),
  );
  return {
    ...pipeline.commands,
    queue: eventing.queue,
    /** The store fails one write, after it took so many. */
    refuseOnce: (store: string, { after = 0 } = {}) => refusals.set(store, after),
    /** Runs once the job has read the log and before its fold is written. */
    beforeFoldWrite: (during: () => Promise<void>) => duringWrites.push(during),
    /** From now on the pipeline takes no event of this game, as after an erasure. */
    refuse: (game: string) => refusedGames.add(game),
    /** The log holds this event, but the replica that is read does not show it yet. */
    hideFromReads: (game: string, points: number) => unseenKeys.add(`${TENANT}:${game}:${points}`),
    writes,
    told,
    uncached,
    stored: async (game: string) =>
      (await eventing.eventsOf({ tenantId: TENANT, aggregateType: "trace", aggregateId: game }))
        .length,
    held: () => ({
      totals: Object.fromEntries(totals),
      rows: [...rows.values()].toSorted((a, b) => a - b),
      added: added.toSorted((a, b) => a - b),
    }),
  };
}

const score = (game: string, points: number) => ({ game, key: String(points), points });
const batchOf = (...scores: ReturnType<typeof score>[]): Scores => ({
  tenantId: TENANT,
  batchId: "batch-1",
  occurredAt: 1_700_000_000_000,
  scores,
});
const TWO_GAMES = batchOf(score("chess", 1), score("chess", 2), score("go", 4), score("go", 8));
const TWO_GAMES_HELD = {
  totals: { chess: 3, go: 12 },
  rows: [1, 2, 4, 8],
  added: [1, 2, 4, 8],
};

const TWO_GAMES_AND_ONE_HELD = {
  totals: { chess: 19, go: 12 },
  rows: [1, 2, 4, 8, 16],
  added: [1, 2, 4, 8, 16],
};

describe("given a command that brings in history", () => {
  describe("when it brings in two aggregates with two events each", () => {
    /** @scenario "Old aggregates are folded in memory and written once" */
    it("stores the events, writes each projection once and queues nothing", async () => {
      const { importScores, queue, stored, held, writes, told } = worker();

      await importScores.send(TWO_GAMES);
      await queue.drain();

      expect(queue.failures).toEqual([]);
      expect([await stored("chess"), await stored("go")]).toEqual([2, 2]);
      expect(held()).toEqual(TWO_GAMES_HELD);
      expect(writes.toSorted()).toEqual(["rows", "sums", "total"]);
      expect(queue.stagedCount).toBe(0);
      expect(told).toEqual([]);
    });
  });

  describe("when it holds an event twice", () => {
    /** @scenario "A command that holds an event twice stores it once" */
    it("stores and counts the first one only", async () => {
      const { importScores, queue, stored, held } = worker();
      const twice = [score("chess", 1), { ...score("chess", 1), points: 64 }, score("chess", 2)];

      await importScores.send(batchOf(...twice));
      await queue.drain();

      expect(queue.failures).toEqual([]);
      expect(await stored("chess")).toBe(2);
      expect(held()).toEqual({ totals: { chess: 3 }, rows: [1, 2], added: [1, 2] });
    });
  });

  describe("when another command of the same millisecond holds the same event", () => {
    /** @scenario "Two commands sent at the same moment count an event once" */
    it("counts it once", async () => {
      const { importScores, queue, stored, held } = worker();
      await importScores.send(batchOf(score("chess", 1)));
      await queue.drain();

      await importScores.send({ ...batchOf(score("chess", 1)), batchId: "batch-2" });
      await queue.drain({ rounds: 3 });

      expect(queue.failures).toEqual([]);
      expect(await stored("chess")).toBe(1);
      expect(held()).toEqual({ totals: { chess: 1 }, rows: [1], added: [1] });
    });
  });

  describe("when an aggregate takes long to fold", () => {
    /** @scenario "A long fold leaves the process to other work in between" */
    it.each(["a new", "a known"])("lets the process do other work during %s one", async (kind) => {
      let turn = 0;
      const foldedIn = new Set<number>();
      const others = setInterval(() => turn++, 1);
      const { recordScores, importScores, queue, held } = worker({
        whileFolding: () => {
          foldedIn.add(turn);
          const from = performance.now();
          while (performance.now() - from < 10);
        },
      });
      if (kind === "a known") await recordScores.send(batchOf(score("chess", 100)));
      await queue.drain({ rounds: 3 });
      foldedIn.clear();

      const scores = Array.from({ length: 12 }, (_, points) => score("chess", points));
      await importScores.send({ ...batchOf(...scores), occurredAt: TWO_GAMES.occurredAt + 1 });
      await queue.drain({ rounds: 3 });
      clearInterval(others);

      expect(held().totals).toEqual({ chess: kind === "a known" ? 166 : 66 });
      expect(foldedIn.size).toBeGreaterThan(1);
    });
  });

  describe("when a fold keeps what it wrote in a cache", () => {
    /** @scenario "Folded history leaves no copy in the cache" */
    it("asks the fold's store to keep none", async () => {
      const { importScores, queue, uncached } = worker();

      await importScores.send(TWO_GAMES);
      await queue.drain();

      expect(uncached.toSorted()).toEqual(["chess", "go"]);
    });
  });

  describe("when a store refuses its write once", () => {
    /** @scenario "A job that failed between two stores counts nothing twice" */
    it.each(["total", "rows", "sums"])("leaves the same data for %s", async (refused) => {
      const { importScores, queue, stored, held, writes, refuseOnce } = worker();
      refuseOnce(refused);

      await importScores.send(TWO_GAMES);
      await queue.drain({ rounds: 2 });

      expect(queue.failures).toHaveLength(1);
      expect([await stored("chess"), await stored("go")]).toEqual([2, 2]);
      expect(held()).toEqual(TWO_GAMES_HELD);
      expect(writes.filter((store) => store === "sums")).toHaveLength(1);
      expect(writes.at(-1)).toBe("sums");
    });
  });

  describe("when another command wrote to one of its aggregates", () => {
    /** @scenario "An aggregate another command wrote to is folded again from the log" */
    it("adds only the event that is new, onto the stored state", async () => {
      const { recordScores, importScores, queue, stored, held } = worker();
      await recordScores.send(batchOf(score("chess", 1)));
      await queue.drain({ rounds: 3 });

      await importScores.send({ ...TWO_GAMES, occurredAt: TWO_GAMES.occurredAt + 1 });
      await queue.drain({ rounds: 3 });

      expect(queue.failures).toEqual([]);
      expect([await stored("chess"), await stored("go")]).toEqual([2, 2]);
      expect(held()).toEqual(TWO_GAMES_HELD);
    });
  });

  describe("when a store refuses a batch with one known aggregate and one new", () => {
    /** @scenario "A retry of a mixed batch counts the known aggregate once" */
    it.each(["total", "rows", "sums"])("counts nothing twice for %s", async (refused) => {
      const { recordScores, importScores, queue, stored, held, refuseOnce } = worker();
      await recordScores.send(batchOf(score("chess", 1)));
      await queue.drain({ rounds: 3 });
      refuseOnce(refused);

      await importScores.send({ ...TWO_GAMES, occurredAt: TWO_GAMES.occurredAt + 1 });
      await queue.drain({ rounds: 5 });

      expect(queue.failures).toHaveLength(1);
      expect([await stored("chess"), await stored("go")]).toEqual([2, 2]);
      expect(held()).toEqual(TWO_GAMES_HELD);
    });
  });

  describe("when its job is delivered again after every store took its write", () => {
    /** @scenario "A job delivered again after its writes counts nothing twice" */
    it("leaves the same data", async () => {
      const { importScores, queue, stored, held } = worker();
      await importScores.send(TWO_GAMES);
      await queue.drain();

      await importScores.send(TWO_GAMES);
      await queue.drain({ rounds: 3 });

      expect(queue.failures).toEqual([]);
      expect([await stored("chess"), await stored("go")]).toEqual([2, 2]);
      expect(held()).toEqual(TWO_GAMES_HELD);
    });

    /** @scenario "An event another command records between two deliveries counts once" */
    it("counts an event recorded in between once", async () => {
      const { recordScores, importScores, queue, stored, held } = worker();
      await importScores.send(TWO_GAMES);
      await queue.drain();
      await recordScores.send(batchOf(score("chess", 16)));
      await queue.drain({ rounds: 3 });

      await importScores.send(TWO_GAMES);
      await queue.drain({ rounds: 3 });

      expect(queue.failures).toEqual([]);
      expect([await stored("chess"), await stored("go")]).toEqual([3, 2]);
      expect(held()).toEqual(TWO_GAMES_AND_ONE_HELD);
    });

    /** @scenario "A known aggregate whose job is delivered again counts nothing twice" */
    it("counts an aggregate that was known before the first delivery once", async () => {
      const { recordScores, importScores, queue, stored, held } = worker();
      await recordScores.send(batchOf(score("chess", 16)));
      await queue.drain({ rounds: 3 });

      for (let delivery = 0; delivery < 3; delivery++) {
        await importScores.send(TWO_GAMES);
        await queue.drain({ rounds: 3 });
      }

      expect(queue.failures).toEqual([]);
      expect([await stored("chess"), await stored("go")]).toEqual([3, 2]);
      expect(held()).toEqual(TWO_GAMES_AND_ONE_HELD);
    });
  });

  describe("when one of its aggregates is refused before its job is delivered again", () => {
    /** @scenario "A retry with fewer aggregates adds no row a second time" */
    it("adds nothing to the rows that add up", async () => {
      const { importScores, queue, held, refuse } = worker();
      await importScores.send(TWO_GAMES);
      await queue.drain();
      refuse("go");

      await importScores.send(TWO_GAMES);
      await queue.drain({ rounds: 3 });

      expect(queue.failures).toEqual([]);
      expect(held()).toEqual(TWO_GAMES_HELD);
    });

    /** @scenario "A retry with fewer aggregates loses no row of the others" */
    it("adds the rows of the others that were not written yet", async () => {
      const { importScores, queue, held, refuse, refuseOnce } = worker();
      const scores = Array.from({ length: 5_100 }, (_, index) =>
        score(index < 100 ? "go" : "chess", index),
      );
      refuseOnce("sums", { after: 1 });
      await importScores.send(batchOf(...scores));
      await queue.drain();
      expect(held().added).toHaveLength(5_000);
      refuse("go");

      await queue.drain({ rounds: 3 });

      expect(queue.failures).toHaveLength(1);
      expect(held().added).toEqual(scores.map(({ points }) => points));
    });
  });

  describe("when the log does not show one of the events it brought in yet", () => {
    /** @scenario "An event the log does not show yet is folded in" */
    it("folds that event in too", async () => {
      const { recordScores, importScores, queue, held, hideFromReads } = worker();
      await recordScores.send(batchOf(score("chess", 16)));
      await queue.drain({ rounds: 3 });
      hideFromReads("chess", 1);

      await importScores.send(TWO_GAMES);
      await queue.drain({ rounds: 5 });

      expect(queue.failures).toEqual([]);
      expect(held()).toEqual(TWO_GAMES_AND_ONE_HELD);
    });
  });

  describe("when another command records an event while the job writes", () => {
    /** @scenario "An event recorded while history is written is not lost" */
    it("keeps that event in the folded state", async () => {
      const { recordScores, importScores, queue, stored, held, beforeFoldWrite } = worker();
      beforeFoldWrite(async () => {
        await recordScores.send(batchOf(score("chess", 16)));
        await queue.drain({ rounds: 3 });
      });

      await importScores.send(TWO_GAMES);
      await queue.drain({ rounds: 5 });

      expect(queue.failures).toEqual([]);
      expect([await stored("chess"), await stored("go")]).toEqual([3, 2]);
      expect(held()).toEqual(TWO_GAMES_AND_ONE_HELD);
    });
  });

  describe("when it also asks to coalesce its appends", () => {
    /** @scenario "A history command does not coalesce its appends" */
    it("refuses the registration", () => {
      expect(() => worker({ coalesceMaxBatch: 10 })).toThrow(/cannot coalesce/);
    });
  });

  describe("when its pipeline keeps rows that span aggregates", () => {
    /** @scenario "A pipeline with rows that span aggregates takes no history command" */
    it("refuses the command and stores nothing", async () => {
      const { importScores, queue, stored, held } = worker({ keyed: true });

      await importScores.send(TWO_GAMES);
      await queue.drain();

      expect(queue.failures).toHaveLength(1);
      expect(await stored("chess")).toBe(0);
      expect(held()).toEqual({ totals: {}, rows: [], added: [] });
    });
  });
});
