/**
 * @vitest-environment node
 * The piece answers' Redis repository skips its commands instead of queuing them (ADR-213 v3).
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 */
import { describe, expect, it } from "vitest";

import {
  MERGE_LINE_ANSWER_SCRIPT,
  PII_PIECE_ANSWER_MAX_IN_FLIGHT,
  type PiiPieceAnswerRedis,
  RedisPiiPieceAnswerRepository,
} from "../redis.pii-piece-answer.repository.ts";

/** A connection in `status`, holding replies until `release` when asked to; `failing` rejects. */
function connection(status: string, { hold = false, failing = "" } = {}) {
  const sent: string[] = [];
  const waiting: (() => void)[] = [];
  const reply = <T>(value: T) =>
    hold ? new Promise<T>((resolve) => waiting.push(() => resolve(value))) : Promise.resolve(value);
  const redis: PiiPieceAnswerRedis = {
    status,
    get: (key: string) => {
      sent.push(`get ${key}`);
      if (failing !== "" && key.endsWith(`:${failing}`)) return Promise.reject(new Error("OOM"));
      return reply("[]");
    },
    set: (key: string) => {
      sent.push(`set ${key}`);
      return reply("OK");
    },
    evalsha: (_sha: string, _keys: 1, key: string) => {
      sent.push(`evalsha ${key}`);
      return reply(1);
    },
    eval: (_script: string, _keys: 1, key: string) => {
      sent.push(`eval ${key}`);
      return reply(1);
    },
  };
  return {
    redis,
    sent,
    release: () => waiting.splice(0).forEach((resolve) => resolve()),
  };
}

const entries = [{ key: "a", value: "[]" }];

describe("given the Redis connection is not ready", () => {
  describe.each(["connecting", "reconnecting", "end"])("when it is %s", (status) => {
    /** @scenario "Reuse is skipped while Redis is not connected" */
    it("reads and writes nothing, and says the read was skipped", async () => {
      const { redis, sent } = connection(status);
      const repository = RedisPiiPieceAnswerRepository.create({ redis });

      const found = repository.findValues({ keys: ["a"] });
      const written = await repository.setValues({ entries, ttlMs: 1_000 });

      await expect(found).rejects.toThrow("skipped");
      expect(written).toBe(0);
      expect(sent).toEqual([]);
    });
  });
});

describe("given the cap of commands in flight is reached", () => {
  describe("when another read comes", () => {
    /** @scenario "Reuse is skipped while Redis is not connected" */
    it("skips it, and reads again once the others answered", async () => {
      const { redis, sent, release } = connection("ready", { hold: true });
      const repository = RedisPiiPieceAnswerRepository.create({ redis });
      const keys = Array.from({ length: PII_PIECE_ANSWER_MAX_IN_FLIGHT }, (_, i) => `k${i}`);

      const full = repository.findValues({ keys });
      const skipped = repository.findValues({ keys: ["extra"] });
      await expect(skipped).rejects.toThrow("skipped");
      release();
      await full;
      const after = repository.findValues({ keys: ["extra"] });
      release();

      expect(await after).toEqual([{ key: "extra", value: "[]" }]);
      expect(sent).toHaveLength(PII_PIECE_ANSWER_MAX_IN_FLIGHT + 1);
    });
  });
});

describe("given one command of a full batch fails while the others wait", () => {
  describe("when another read comes", () => {
    /** @scenario "Reuse is skipped while Redis is not connected" */
    it("still counts the waiting ones and skips it", async () => {
      const { redis, release } = connection("ready", { hold: true, failing: "k0" });
      const repository = RedisPiiPieceAnswerRepository.create({ redis });
      const keys = Array.from({ length: PII_PIECE_ANSWER_MAX_IN_FLIGHT }, (_, i) => `k${i}`);

      const full = repository.findValues({ keys });
      const failed = await full.then(
        () => "answered",
        () => "failed",
      );
      // One place came back, so two more would pass the cap.
      const skipped = repository.findValues({ keys: ["k1", "k2"] });
      await expect(skipped).rejects.toThrow("skipped");
      release();

      expect(failed).toBe("failed");
    });
  });
});

describe("given one write of a batch fails", () => {
  describe("when the batch settles", () => {
    /** @scenario "Reuse is skipped while Redis is not connected" */
    it("answers how many of the others were written", async () => {
      const sent: string[] = [];
      const redis: PiiPieceAnswerRedis = {
        status: "ready",
        get: () => Promise.resolve(null),
        set: (key: string) => {
          sent.push(key);
          return key.endsWith(":b") ? Promise.reject(new Error("OOM")) : Promise.resolve("OK");
        },
        evalsha: () => Promise.reject(new Error("unused")),
        eval: () => Promise.reject(new Error("unused")),
      };
      const repository = RedisPiiPieceAnswerRepository.create({ redis });

      const written = await repository.setValues({
        entries: [...entries, { key: "b", value: "[]" }, { key: "c", value: "[]" }],
        ttlMs: 1_000,
      });

      expect(sent).toHaveLength(3);
      expect(written).toBe(2);
    });
  });
});

describe("given Redis does not hold the merge script yet", () => {
  describe("when a line answer is merged", () => {
    /** @scenario "Processes keeping the same line at once keep every finding" */
    it("sends the script whole once its hash is refused, and counts the write", async () => {
      const sent: string[] = [];
      const redis: PiiPieceAnswerRedis = {
        status: "ready",
        get: () => Promise.resolve(null),
        set: () => Promise.resolve("OK"),
        evalsha: (sha: string) => {
          sent.push(`evalsha ${sha.length}`);
          return Promise.reject(new Error("NOSCRIPT No matching script. Please use EVAL."));
        },
        eval: (script: string, _keys: 1, key: string, ...args: string[]) => {
          sent.push(`eval ${script === MERGE_LINE_ANSWER_SCRIPT} ${key} ${args.join(" ")}`);
          return Promise.resolve(1);
        },
      };
      const repository = RedisPiiPieceAnswerRepository.create({ redis });

      const written = await repository.mergeValues({ entries, ttlMs: 1_000 });

      expect(sent).toEqual(["evalsha 40", "eval true data-privacy:pii-piece-answer:a [] 1000"]);
      expect(written).toBe(1);
    });
  });
});
