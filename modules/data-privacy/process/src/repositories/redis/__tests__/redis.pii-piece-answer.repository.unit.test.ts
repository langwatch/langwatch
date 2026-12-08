/**
 * @vitest-environment node
 * The piece answers' Redis repository skips its commands instead of queuing them (ADR-213 v3).
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 */
import { describe, expect, it } from "vitest";

import {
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
    it("reads and writes nothing", async () => {
      const { redis, sent } = connection(status);
      const repository = RedisPiiPieceAnswerRepository.create({ redis });

      const found = await repository.findValues({ keys: ["a"] });
      const written = await repository.setValues({ entries, ttlMs: 1_000 });

      expect(found).toEqual([]);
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
      const skipped = await repository.findValues({ keys: ["extra"] });
      release();
      await full;
      const after = repository.findValues({ keys: ["extra"] });
      release();

      expect(skipped).toEqual([]);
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
      const skipped = await repository.findValues({ keys: ["k1", "k2"] });
      release();

      expect(failed).toBe("failed");
      expect(skipped).toEqual([]);
    });
  });
});
