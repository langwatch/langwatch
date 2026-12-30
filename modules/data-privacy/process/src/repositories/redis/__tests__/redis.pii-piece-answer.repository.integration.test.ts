/**
 * @vitest-environment node
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PII_LINE_ANSWER_TTL_MS } from "../../../rules/pii-line-answers.rules.ts";
import {
  pieceAnswerKeyOf,
  piiPieceAnswerKey,
  isCleanStoredAnswer,
  unitedStoredAnswers,
} from "../../../rules/pii-piece-answers.rules.ts";
import { PiiPieceAnswersService } from "../../../services/pii-piece-answers.service.ts";
import { RedisPiiPieceAnswerRepository } from "../redis.pii-piece-answer.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const RUN = `test-${Date.now()}`;
const PREFIX = "data-privacy:pii-piece-answer:";

describe.skipIf(!redisUrl)("the PII model's piece answers over Redis", () => {
  let redis: RedisConnection;

  beforeAll(async () => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    // The repository skips its commands until the connection is ready.
    await redis.ping();
  });

  afterAll(async () => {
    const keys = await redis?.keys(`${PREFIX}${RUN}*`);
    if (keys && keys.length > 0) await redis.del(...keys);
    await redis?.quit();
  });

  describe("when one process keeps an answer", () => {
    /** @scenario "Answers are shared across processes through Redis and expire" */
    it("lets another read it, kept for the time to live it was given", async () => {
      const writer = RedisPiiPieceAnswerRepository.create({ redis });
      const reader = RedisPiiPieceAnswerRepository.create({ redis });

      await writer.mergeValues({
        entries: [
          { key: `${RUN}-kept`, value: '[["EMAIL_ADDRESS",9,24,1]]' },
          { key: `${RUN}-short`, value: "[]" },
        ],
        ttlMs: 60_000,
      });
      const found = await reader.findValues({
        keys: [`${RUN}-kept`, `${RUN}-short`, `${RUN}-missing`],
      });
      const ttl = await redis.pttl(`${PREFIX}${RUN}-kept`);

      expect(found).toEqual([
        { key: `${RUN}-kept`, value: '[["EMAIL_ADDRESS",9,24,1]]' },
        { key: `${RUN}-short`, value: "[]" },
      ]);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60_000);
    });

    /** @scenario "Answers are shared across processes through Redis and expire" */
    it("lets another read nothing once the time to live has passed", async () => {
      const writer = RedisPiiPieceAnswerRepository.create({ redis });
      const reader = RedisPiiPieceAnswerRepository.create({ redis });

      const written = await writer.mergeValues({
        entries: [{ key: `${RUN}-lapses`, value: "[]" }],
        ttlMs: 150,
      });

      expect(written).toBe(1);
      await vi.waitFor(
        async () => expect(await reader.findValues({ keys: [`${RUN}-lapses`] })).toEqual([]),
        { timeout: 10_000, interval: 50 },
      );
    }, 15_000);
  });

  describe("when a clean answer lands after another process kept a finding for the same line", () => {
    /** @scenario "Answers are shared across processes through Redis and expire" */
    it("keeps the finding", async () => {
      const finder = RedisPiiPieceAnswerRepository.create({ redis });
      const clean = RedisPiiPieceAnswerRepository.create({ redis });

      await finder.mergeValues({
        entries: [{ key: `${RUN}-raced`, value: '[["PERSON",0,6,1]]' }],
        ttlMs: 60_000,
      });
      await clean.mergeValues({ entries: [{ key: `${RUN}-raced`, value: "[]" }], ttlMs: 60_000 });

      expect(await clean.findValues({ keys: [`${RUN}-raced`] })).toEqual([
        { key: `${RUN}-raced`, value: '[["PERSON",0,6,1]]' },
      ]);
    });
  });

  describe("when a line answer is merged with values the script and the process each unite", () => {
    /** @scenario "Processes keeping the same line at once keep every finding" */
    it.each([
      { held: undefined, fresh: "[]" },
      { held: undefined, fresh: '[["PERSON",0,6,1]]' },
      { held: "[]", fresh: '[["PERSON",34,43,0.9]]' },
      { held: '[["PERSON",34,40,0.6]]', fresh: '[["LOCATION",38,43,0.85]]' },
      { held: '[["PERSON",5,9,0.5]]', fresh: '[["PERSON",5,12,0.5],["EMAIL_ADDRESS",20,31,1]]' },
      { held: '{"not":"tuples"}', fresh: '[["PERSON",0,6,1]]' },
      { held: "not json", fresh: '[["PERSON",0,6,0.123456789]]' },
      { held: '[["",0,1,1]]', fresh: '[["PERSON",2,3,0.9]]' },
      { held: '[["PERSON",0.5,1,1]]', fresh: '[["PERSON",2,3,0.9]]' },
      { held: '[["PERSON",0,1,1,"extra"]]', fresh: '[["PERSON",2,3,0.9]]' },
      { held: '[["PERSON",0,1]]', fresh: '[["PERSON",2,3,0.9]]' },
      { held: '[["PERSON",0,4,0.30000000000000004]]', fresh: '[["LOCATION",2,6,0.3]]' },
      { held: '[["PERSON",0,6,1]]', fresh: "[]" },
      { held: "not json", fresh: "[]" },
    ])("stores what the process would, from $held and $fresh", async ({ held, fresh }) => {
      const key = `${RUN}-union-${held}-${fresh}`;
      if (held !== undefined) await redis.set(`${PREFIX}${key}`, held);
      await RedisPiiPieceAnswerRepository.create({ redis }).mergeValues({
        entries: [{ key, value: fresh }],
        ttlMs: 60_000,
      });

      const expected =
        held !== undefined && isCleanStoredAnswer(fresh)
          ? held
          : unitedStoredAnswers({ held, fresh });
      expect(await redis.get(`${PREFIX}${key}`)).toBe(expected);
    });
  });

  describe("when a clean answer lands on a line kept clean", () => {
    /** @scenario "Line answers are shared across processes through Redis for a day" */
    it("leaves its time to live as it was", async () => {
      const key = `${RUN}-clean-ttl`;
      await redis.set(`${PREFIX}${key}`, "[]", "PX", 30_000);

      const written = await RedisPiiPieceAnswerRepository.create({ redis }).mergeValues({
        entries: [{ key, value: "[]" }],
        ttlMs: 60_000,
      });

      expect(written).toBe(1);
      expect(await redis.pttl(`${PREFIX}${key}`)).toBeLessThanOrEqual(30_000);
    });
  });

  describe("when two processes check the same piece", () => {
    /** @scenario "Answers are shared across processes through Redis and expire" */
    it("answers the second from the first's answer, with no text in Redis", async () => {
      const counts: Record<string, number> = {};
      const processAnswers = () =>
        PiiPieceAnswersService.create({
          repository: RedisPiiPieceAnswerRepository.create({ redis }),
          key: piiPieceAnswerKey("test-key-pepper"),
          model: RUN,
          metrics: {
            pieceAnswers: (outcome, pieces) => {
              if (pieces > 0) counts[outcome] = (counts[outcome] ?? 0) + pieces;
            },
          },
        });
      const scope = { projectId: `${RUN}-project`, piiRedactionLevel: "STRICT" as const };
      const text = "write to ana@example.com today";
      const answer = {
        findings: [{ entity_type: "EMAIL_ADDRESS", start: 9, end: 24, score: 1 }],
        anonymized: "write to <EMAIL_ADDRESS> today",
      };

      await processAnswers().remember({ scope, answered: [{ text, answer }] });
      const [recalled] = await processAnswers().recall({ scope, texts: [text] });
      const key = pieceAnswerKeyOf({
        key: piiPieceAnswerKey("test-key-pepper"),
        model: RUN,
        scope,
        text,
      });
      const stored = await redis.get(`${PREFIX}${key}`);
      await redis.del(`${PREFIX}${key}`);

      expect(recalled).toEqual(answer);
      expect(counts).toEqual({ kept: 1, hit: 1 });
      expect(stored).toBe('[["EMAIL_ADDRESS",9,24,1]]');
      expect(key).not.toContain("ana");
    });
  });

  describe("when one process keeps a line's answer", () => {
    /** @scenario "Line answers are shared across processes through Redis for a day" */
    it("lets another process read the same findings, kept for 24 hours", async () => {
      const processAnswers = () =>
        PiiPieceAnswersService.create({
          repository: RedisPiiPieceAnswerRepository.create({ redis }),
          key: piiPieceAnswerKey("test-key-pepper"),
          model: RUN,
          metrics: { pieceAnswers: () => undefined },
        });
      const scope = { projectId: `${RUN}-line`, piiRedactionLevel: "STRICT" as const };
      const text = "Escalate disputed transactions to Ana Silva, the lead on duty.";
      const findings = [{ entity_type: "PERSON", start: 34, end: 43, score: 0.9 }];

      await processAnswers().rememberLines({
        scope,
        lines: [{ text, findings }],
        ttlMs: PII_LINE_ANSWER_TTL_MS,
      });
      const [recalled] = await processAnswers().recall({ scope, texts: [text] });
      const key = pieceAnswerKeyOf({
        key: piiPieceAnswerKey("test-key-pepper"),
        model: RUN,
        scope,
        text,
      });
      const ttl = await redis.pttl(`${PREFIX}${key}`);
      const stored = await redis.get(`${PREFIX}${key}`);
      await redis.del(`${PREFIX}${key}`);

      expect(recalled?.findings).toEqual(findings);
      expect(stored).toBe('[["PERSON",34,43,0.9]]');
      expect(ttl).toBeGreaterThan(PII_LINE_ANSWER_TTL_MS - 60_000);
      expect(ttl).toBeLessThanOrEqual(PII_LINE_ANSWER_TTL_MS);
    });
  });

  describe("when three processes keep the same line at once, two with different names", () => {
    /** @scenario "Processes keeping the same line at once keep every finding" */
    it("keeps both names, in the shape the previous release reads", async () => {
      const processAnswers = () =>
        PiiPieceAnswersService.create({
          repository: RedisPiiPieceAnswerRepository.create({ redis }),
          key: piiPieceAnswerKey("test-key-pepper"),
          model: RUN,
          metrics: { pieceAnswers: () => undefined },
        });
      const scope = { projectId: `${RUN}-race`, piiRedactionLevel: "STRICT" as const };
      const text = "Escalate disputed transactions to Ana Silva or to Rui Costa on duty.";
      const ana = { entity_type: "PERSON", start: 34, end: 43, score: 0.9 };
      const rui = { entity_type: "PERSON", start: 50, end: 59, score: 0.8 };
      const keep = (findings: (typeof ana)[]) =>
        processAnswers().rememberLines({
          scope,
          lines: [{ text, findings }],
          ttlMs: PII_LINE_ANSWER_TTL_MS,
        });

      await Promise.all([keep([ana]), keep([rui]), keep([])]);
      const key = pieceAnswerKeyOf({
        key: piiPieceAnswerKey("test-key-pepper"),
        model: RUN,
        scope,
        text,
      });
      const stored = await redis.get(`${PREFIX}${key}`);
      const ttl = await redis.pttl(`${PREFIX}${key}`);
      const [recalled] = await processAnswers().recall({ scope, texts: [text] });
      await redis.del(`${PREFIX}${key}`);

      expect(stored).toBe('[["PERSON",34,43,0.9],["PERSON",50,59,0.8]]');
      expect(recalled?.findings).toEqual([ana, rui]);
      expect(ttl).toBeGreaterThan(PII_LINE_ANSWER_TTL_MS - 60_000);
    });
  });
});
