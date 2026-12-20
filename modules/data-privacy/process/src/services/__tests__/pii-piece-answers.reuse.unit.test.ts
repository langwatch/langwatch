/**
 * @vitest-environment node
 * The PII model's answer for a piece it already checked, reused instead of a call (ADR-213 v3).
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import {
  type KeptPieceAnswer,
  PiiPieceAnswerRepository,
} from "../../repositories/pii-piece-answer.repository.ts";
import {
  type PiiPieceAnswerRedis,
  RedisPiiPieceAnswerRepository,
} from "../../repositories/redis/redis.pii-piece-answer.repository.ts";
import { planEvaluationText, pieceTextOf } from "../../rules/pii-redaction-split.rules.ts";
import { setup } from "./pii-redaction-model.split-setup.fixture.ts";
import { filler, type PlantedValue } from "./pii-redaction-split.fixture.ts";

const email = (value: string): PlantedValue => ({ value, entity: "EMAIL_ADDRESS", score: 1 });

/** Every piece text the check plans for `text`, as a split channel cuts it. */
function checkPieces(text: string): string[] {
  const plan = planEvaluationText({ text, splitting: true });
  if (plan.kind !== "split") return [text];
  return plan.calls.flatMap((call) =>
    call.pieces.map((piece) => pieceTextOf({ texts: [text], piece })),
  );
}

/** A Redis that refuses every read and write. */
class DownPieceAnswerRepository extends PiiPieceAnswerRepository {
  findValues(): Promise<KeptPieceAnswer[]> {
    return Promise.reject(new Error("connection refused"));
  }
  setValues(): Promise<number> {
    return Promise.reject(new Error("connection refused"));
  }
  mergeValues(): Promise<number> {
    return Promise.reject(new Error("connection refused"));
  }
}

/** A Redis that never answers a read. */
class HungPieceAnswerRepository extends PiiPieceAnswerRepository {
  findValues(): Promise<KeptPieceAnswer[]> {
    return new Promise(() => undefined);
  }
  setValues({ entries }: { entries: readonly KeptPieceAnswer[] }): Promise<number> {
    return Promise.resolve(entries.length);
  }
  mergeValues({ entries }: { entries: readonly KeptPieceAnswer[] }): Promise<number> {
    return Promise.resolve(entries.length);
  }
}

/** Lets the answers a finished check keeps land. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("given a guardrail check of 8,000 characters the model answered", () => {
  const text = `${filler(3_000)} mail ana@example.com now ${filler(4_970, 900)}`;
  const planted = [email("ana@example.com")];

  describe("when the same check comes again", () => {
    /** @scenario "A guardrail check sent again is answered without calling the model" */
    it("answers the same without a call, and bills it as before", async () => {
      const process = setup({ planted, pieceAnswers: MemoryPiiPieceAnswerRepository.create() });
      const first = await process.evaluate(text);
      await settled();
      const callsAfterFirst = process.checkModel.calls.length;

      const second = await process.evaluate(text);

      expect(first.kind).toBe("answered");
      expect(callsAfterFirst).toBe(checkPieces(text).length);
      expect(second).toEqual(first);
      expect(process.checkModel.calls).toHaveLength(callsAfterFirst);
      expect(process.priced).toHaveLength(2);
      expect(process.priced[1]?.characters).toBe(process.priced[0]?.characters);
      expect(process.pieceAnswers.hit).toBe(callsAfterFirst);
      expect(process.usage.at(-1)).toMatchObject({ heldCalls: callsAfterFirst, outcome: "ok" });
    });
  });

  describe("when another set of entities or another threshold checks the same text", () => {
    /** @scenario "An answer is reused only under the same project and settings" */
    it("calls the model for every piece", async () => {
      const process = setup({ planted, pieceAnswers: MemoryPiiPieceAnswerRepository.create() });
      await process.evaluate(text);
      await settled();
      const pieces = process.checkModel.calls.length;

      await process.evaluate(text, { entities: ["email_address"] });
      await process.evaluate(text, { minThreshold: 0.9 });

      expect(process.checkModel.calls).toHaveLength(3 * pieces);
    });
  });
});

describe("given a guardrail check of a conversation the model answered", () => {
  const turn = `[{"role":"system","content":"${filler(6_000)}"},{"role":"user","content":"${filler(1_500, 3_000)}"}`;

  describe("when the next turn adds a message at its end", () => {
    /** @scenario "A longer conversation calls the model only for its new pieces" */
    it("sends only the pieces that changed", async () => {
      const process = setup({ pieceAnswers: MemoryPiiPieceAnswerRepository.create() });
      const first = `${turn}]`;
      const next = `${turn},{"role":"assistant","content":"${filler(1_200, 6_000)}"}]`;
      await process.evaluate(first);
      await settled();
      const sentBefore = process.checkModel.calls.length;

      const answer = await process.evaluate(next);

      const known = new Set(checkPieces(first));
      const changed = checkPieces(next).filter((piece) => !known.has(piece));
      expect(answer.kind).toBe("answered");
      expect(process.checkModel.calls.slice(sentBefore).flat()).toEqual(
        expect.arrayContaining(changed),
      );
      expect(process.checkModel.calls.length - sentBefore).toBe(changed.length);
      expect(changed.length).toBeLessThan(checkPieces(next).length / 3);
    });
  });
});

describe("given a guardrail check of 600 characters the model answered", () => {
  const text = `${filler(300)} write to ana@example.com ${filler(275, 400)}`;
  const planted = [email("ana@example.com")];

  describe("when the same check comes again", () => {
    /** @scenario "A short check sent again is answered without calling the model" */
    it("answers the same without a call", async () => {
      const process = setup({ planted, pieceAnswers: MemoryPiiPieceAnswerRepository.create() });
      const first = await process.evaluate(text);
      await settled();

      const second = await process.evaluate(text);

      expect(first.kind).toBe("answered");
      expect(second).toEqual(first);
      expect(process.single.calls).toHaveLength(1);
    });
  });

  describe("when the model's masked text differs from its findings masked in place", () => {
    /** @scenario "An answer that cannot be rebuilt exactly is not kept" */
    it("keeps nothing, and the next check calls the model", async () => {
      const process = setup({
        planted,
        singleTurnOf: () => "lie",
        pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
      });
      await process.evaluate(text);
      await settled();

      await process.evaluate(text);

      expect(process.single.calls).toHaveLength(2);
      expect(process.pieceAnswers.unkept).toBe(2);
      expect(process.pieceAnswers.kept).toBeUndefined();
    });
  });
});

describe("given a span of 20,000 characters one process cleared in pieces", () => {
  const span = `${filler(9_000)} reach ana@example.com today ${filler(10_970, 2_000)}`;
  const planted = [email("ana@example.com")];

  describe("when another process redacts the same span", () => {
    /** @scenario "A long span sent again in another process is not sent to the model" */
    it("clears it the same way without calling the model", async () => {
      const shared = MemoryPiiPieceAnswerRepository.create();
      const one = setup({ planted, slots: undefined, pieceAnswers: shared });
      const other = setup({ planted, pieceAnswers: shared });
      const first = await one.clear([span]);
      await settled();

      const second = await other.clear([span]);

      expect(one.splitModel.calls.length).toBeGreaterThan(1);
      expect(second).toEqual(first);
      expect(first[0]?.includes("[EMAIL_ADDRESS]")).toBe(true);
      expect(other.splitModel.calls).toHaveLength(0);
      expect(other.usage.at(-1)).toMatchObject({ outcome: "held", held: 1 });
    });
  });
});

describe("given a check whose piece fails twice", () => {
  const text = filler(8_000);

  describe("when the same check comes again", () => {
    /** @scenario "A failed check keeps nothing" */
    it("sends every piece again", async () => {
      let turn: "fail" | "answer" = "fail";
      const process = setup({
        checkTurnOf: () => turn,
        pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
      });
      const failed = await process.evaluate(text);
      await settled();
      const sentBefore = process.checkModel.calls.length;
      turn = "answer";

      const answer = await process.evaluate(text);

      expect(failed.kind).toBe("failed");
      expect(answer.kind).toBe("answered");
      expect(process.checkModel.calls.length - sentBefore).toBe(checkPieces(text).length);
    });
  });
});

/** Kept answers whose read outlasts the check's deadline. */
class LateReadPieceAnswerRepository extends PiiPieceAnswerRepository {
  readonly kept = MemoryPiiPieceAnswerRepository.create();
  onRead: () => void = () => undefined;
  async findValues(input: { keys: readonly string[] }): Promise<KeptPieceAnswer[]> {
    this.onRead();
    return this.kept.findValues(input);
  }
  setValues(input: { entries: readonly KeptPieceAnswer[]; ttlMs: number }): Promise<number> {
    return this.kept.setValues(input);
  }
  mergeValues(input: { entries: readonly KeptPieceAnswer[]; ttlMs: number }): Promise<number> {
    return this.kept.mergeValues(input);
  }
}

describe.each([
  ["of 8,000 characters", filler(8_000).trim()],
  ["of 600 characters", filler(600).trim()],
])("given every piece of a check %s has a kept answer", (_size, text) => {
  describe("when its deadline passes while those answers are read", () => {
    /** @scenario "A check past its deadline while reading earlier answers fails unbilled" */
    it("fails as a timeout and bills nothing", async () => {
      const repository = new LateReadPieceAnswerRepository();
      const process = setup({ pieceAnswers: repository });
      const sent = () => process.single.calls.length + process.checkModel.calls.length;
      await process.evaluate(text);
      await settled();
      const pricedBefore = process.priced.length;
      const usageBefore = process.usage.length;
      const sentBefore = sent();
      const deadline = new AbortController();
      repository.onRead = () => deadline.abort();

      const late = await process.evaluate(text, { signal: deadline.signal });

      expect(process.pieceAnswers.kept).toBeGreaterThan(0);
      expect(process.pieceAnswers.unkept ?? 0).toBe(0);
      expect(sent()).toBe(sentBefore);
      expect(late).toMatchObject({ kind: "failed", reason: "timeout" });
      expect(process.priced).toHaveLength(pricedBefore);
      expect(process.usage.slice(usageBefore)).toEqual([
        expect.objectContaining({ outcome: "timeout" }),
      ]);
    });
  });
});

describe("given a short check with no kept answer", () => {
  describe("when its deadline passes while Redis is read", () => {
    /** @scenario "A check past its deadline while reading earlier answers fails unbilled" */
    it("fails as a timeout before any breaker or call", async () => {
      const repository = new LateReadPieceAnswerRepository();
      const process = setup({ pieceAnswers: repository });
      const deadline = new AbortController();
      repository.onRead = () => deadline.abort();

      const late = await process.evaluate(filler(600), { signal: deadline.signal });

      expect(late).toMatchObject({ kind: "failed", reason: "timeout" });
      expect(process.single.calls).toHaveLength(0);
      expect(process.priced).toHaveLength(0);
    });
  });
});

describe("given the Redis connection is reconnecting", () => {
  describe("when a check runs", () => {
    /** @scenario "Reuse is skipped while Redis is not connected" */
    it("calls the model and counts every piece as unavailable, never as a miss", async () => {
      const redis: PiiPieceAnswerRedis = {
        status: "reconnecting",
        get: () => Promise.resolve(null),
        set: () => Promise.resolve("OK"),
        evalsha: () => Promise.resolve(1),
        eval: () => Promise.resolve(1),
      };
      const process = setup({ pieceAnswers: RedisPiiPieceAnswerRepository.create({ redis }) });
      const text = filler(8_000).trim();

      const answer = await process.evaluate(text);
      await settled();

      expect(answer.kind).toBe("answered");
      expect(process.checkModel.calls).toHaveLength(checkPieces(text).length);
      expect(process.pieceAnswers.miss ?? 0).toBe(0);
      expect(process.pieceAnswers.kept ?? 0).toBe(0);
      expect(process.pieceAnswers.unavailable).toBe(2 * checkPieces(text).length);
    });
  });
});

describe("given Redis does not answer", () => {
  const text = filler(8_000);

  describe.each([
    // A refused write counts too; a hung read is cut short while its write still lands.
    ["refuses", () => new DownPieceAnswerRepository(), 2],
    ["hangs", () => new HungPieceAnswerRepository(), 1],
  ])("when it %s", (_how, repository, unavailablePerPiece) => {
    /** @scenario "Reuse never fails a check" */
    it("calls the model for every piece and answers the check", async () => {
      const process = setup({ pieceAnswers: repository() });

      const answer = await process.evaluate(text);
      await settled();

      expect(answer.kind).toBe("answered");
      expect(process.checkModel.calls).toHaveLength(checkPieces(text).length);
      expect(process.pieceAnswers.unavailable).toBe(unavailablePerPiece * checkPieces(text).length);
      expect(process.warnings.length).toBeGreaterThan(0);
    });
  });
});
