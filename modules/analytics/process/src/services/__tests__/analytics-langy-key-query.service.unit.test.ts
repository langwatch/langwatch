/**
 * The recorder around a key's query, over the memory record: what it writes for a Langy session
 * key, and that the run's answer and error never depend on the store.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
import type { LangWatchQLKeyReach } from "@langwatch/analytics-contract";
import { describe, expect, it, vi } from "vitest";

import {
  AnalyticsLangyKeyQueryRepository,
  type LangyKeyQueryRecord,
} from "../../repositories/analytics-langy-key-query.repository.ts";
import { MemoryAnalyticsLangyKeyQueryRepository } from "../../repositories/memory/memory.analytics-langy-key-query.repository.ts";
import { AnalyticsLangyKeyQueryService } from "../analytics-langy-key-query.service.ts";

const LANGY_KEY: LangWatchQLKeyReach = {
  kind: "apiKey",
  apiKeyId: "key-langy",
  userId: "user-1",
  organizationId: "organization-1",
  isLangySessionKey: true,
};

function recorder(
  repository: AnalyticsLangyKeyQueryRepository = MemoryAnalyticsLangyKeyQueryRepository.create(),
  now: () => number = () => 0,
) {
  const warn = vi.fn();
  const service = AnalyticsLangyKeyQueryService.create({
    repository,
    logger: { warn },
    now,
  });
  const entries = async () =>
    (await repository.entriesOf({ apiKeyIds: ["key-langy"] })).get("key-langy")?.entries;
  const states = async () => (await entries())?.map(({ state }) => state);
  return { service, warn, states, entries };
}

/** A store that fails every call, or never answers. */
class BrokenRepository extends AnalyticsLangyKeyQueryRepository {
  calls = 0;
  constructor(private readonly mode: "down" | "slow") {
    super();
  }
  recordStart(): Promise<void> {
    return this.#fail();
  }
  recordEnd(): Promise<void> {
    return this.#fail();
  }
  entriesOf(): Promise<Map<string, LangyKeyQueryRecord>> {
    return Promise.resolve(new Map());
  }
  #fail(): Promise<void> {
    this.calls += 1;
    return this.mode === "down"
      ? Promise.reject(new Error("connection refused"))
      : new Promise(() => {});
  }
}

describe("AnalyticsLangyKeyQueryService", () => {
  describe("given a Langy session key", () => {
    /** @scenario "A Langy key's query is recorded as it starts and as it ends" */
    it("records the query as started while it runs, then as ok", async () => {
      const { service, states } = recorder();
      let during: unknown;

      const answer = await service.track({
        reach: LANGY_KEY,
        run: async () => {
          during = await states();
          return 42;
        },
      });

      expect(answer).toBe(42);
      expect(during).toEqual(["started"]);
      expect(await states()).toEqual(["ok"]);
    });

    /** @scenario "A Langy key's query is recorded with its start and end times" */
    it("keeps the start time while it runs, and the start and end times once it ended", async () => {
      let now = 1_000;
      const { service, entries } = recorder(undefined, () => now);
      let during: unknown;

      await service.track({
        reach: LANGY_KEY,
        run: async () => {
          during = await entries();
          now = 1_500;
        },
      });

      expect(during).toEqual([{ state: "started", startedAt: 1_000 }]);
      expect(await entries()).toEqual([{ state: "ok", startedAt: 1_000, endedAt: 1_500 }]);
    });

    /** @scenario "A Langy key's query that fails is recorded as failed" */
    it("records a throw as failed and rethrows the same error", async () => {
      const { service, states } = recorder();
      const refusal = new Error("statement refused");

      await expect(
        service.track({ reach: LANGY_KEY, run: () => Promise.reject(refusal) }),
      ).rejects.toBe(refusal);

      expect(await states()).toEqual(["failed"]);
    });

    /** @scenario "An aborted query is never marked as ended" */
    it("writes no end once the request is aborted", async () => {
      const { service, states } = recorder();
      const abort = new AbortController();

      await expect(
        service.track({
          reach: LANGY_KEY,
          signal: abort.signal,
          run: async () => {
            abort.abort();
            throw new Error("aborted");
          },
        }),
      ).rejects.toThrow("aborted");

      expect(await states()).toEqual(["started"]);
    });

    /** @scenario "A query that never ends stays started" */
    it("keeps a query that never ends as started", async () => {
      const { service, states } = recorder();

      void service.track({ reach: LANGY_KEY, run: () => new Promise(() => {}) });
      await vi.waitFor(async () => expect(await states()).toEqual(["started"]));
    });
  });

  describe("given two Langy keys of different projects", () => {
    /** @scenario "Two runs at the same time keep their own queries" */
    it("records each key's queries apart while both run", async () => {
      const repository = MemoryAnalyticsLangyKeyQueryRepository.create();
      const { service } = recorder(repository);
      const other = { ...LANGY_KEY, apiKeyId: "key-other", organizationId: "organization-2" };
      let release = () => {};
      const both = new Promise<void>((resolve) => {
        release = resolve;
      });

      const first = service.track({ reach: LANGY_KEY, run: () => both });
      const second = service.track({
        reach: other,
        run: async () => {
          await both;
          throw new Error("statement refused");
        },
      });
      const settled = Promise.allSettled([first, second]);
      const states = async () =>
        [...(await repository.entriesOf({ apiKeyIds: ["key-langy", "key-other"] })).values()].map(
          ({ entries }) => entries.map(({ state }) => state),
        );
      await vi.waitFor(async () => expect(await states()).toEqual([["started"], ["started"]]));
      release();
      await settled;

      expect(await states()).toEqual([["ok"], ["failed"]]);
    });
  });

  describe("given a store that refuses or never answers", () => {
    /** @scenario "A store that fails or is slow never changes the query" */
    it("answers as without the record when the store is down, warning once with the key id", async () => {
      const repository = new BrokenRepository("down");
      const { service, warn } = recorder(repository);

      expect(await service.track({ reach: LANGY_KEY, run: async () => "rows" })).toBe("rows");
      // Both refusals have settled by the next task.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(repository.calls).toBe(2);
      expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
        { apiKeyId: "key-langy", error: "Error" },
      ]);
    });

    /** @scenario "A slow store never holds a query up" */
    it("answers without waiting for either write, and still sends both", async () => {
      vi.useFakeTimers();
      try {
        const repository = new BrokenRepository("slow");
        const { service } = recorder(repository);
        let isAnswered = false;

        void service.track({ reach: LANGY_KEY, run: async () => "rows" }).then(() => {
          isAnswered = true;
        });
        await vi.advanceTimersByTimeAsync(0);

        expect(isAnswered).toBe(true);
        expect(repository.calls).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("passes the run's own error through when the store is down", async () => {
      const { service } = recorder(new BrokenRepository("down"));
      const refusal = new Error("statement refused");

      await expect(
        service.track({ reach: LANGY_KEY, run: () => Promise.reject(refusal) }),
      ).rejects.toBe(refusal);
    });
  });

  describe("given a start write that lands after its query ended", () => {
    /** @scenario "A start that arrives after its end leaves the end standing" */
    it("keeps the end, with both times", async () => {
      const repository = MemoryAnalyticsLangyKeyQueryRepository.create();
      const recordStart = repository.recordStart.bind(repository);
      let land = () => {};
      const landed = new Promise<void>((resolve) => {
        land = resolve;
      });
      const late = vi
        .spyOn(repository, "recordStart")
        .mockImplementation((input) => landed.then(() => recordStart(input)));
      let now = 1_000;
      const { service, entries } = recorder(repository, () => now);
      const ended = [{ state: "ok", startedAt: 1_000, endedAt: 1_500 }];

      await service.track({
        reach: LANGY_KEY,
        run: async () => {
          now = 1_500;
        },
      });
      expect(await entries()).toEqual(ended);
      land();
      await late.mock.results[0]?.value;

      expect(await entries()).toEqual(ended);
    });
  });

  describe("given any other key", () => {
    /** @scenario "Any other key's query is not recorded" */
    it.each<[string, LangWatchQLKeyReach | undefined]>([
      ["a project credential", { kind: "project", projectId: "project-1" }],
      [
        "an ordinary API key",
        { kind: "apiKey", apiKeyId: "key-1", userId: null, organizationId: "organization-1" },
      ],
      [
        "a CLI access token",
        {
          kind: "cliAccessToken",
          userId: "user-1",
          organizationId: "organization-1",
          projectId: "project-1",
          teamId: "team-1",
        } as LangWatchQLKeyReach,
      ],
      ["no key at all", undefined],
    ])("never calls the store for %s", async (_name, reach) => {
      const repository = new BrokenRepository("down");
      const { service, warn } = recorder(repository);

      expect(await service.track({ reach, run: async () => "rows" })).toBe("rows");

      expect(repository.calls).toBe(0);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
