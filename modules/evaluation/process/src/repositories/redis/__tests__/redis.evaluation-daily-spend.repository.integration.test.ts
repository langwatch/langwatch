/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-daily-cap.feature
 */
import type { EventingCommandSender } from "@langwatch/eventing";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  buildExecuteCommand,
  buildMonitor,
} from "../../../__tests__/support/evaluation-execution.fixtures.ts";
import type {
  RecordEvaluationLifecycleCompletedCommandData,
  RecordEvaluationRanCommandData,
  RecordMonitorErrorRateExceededCommandData,
  RecordOnlineEvaluationCappedCommandData,
  RecordBatchWindowSettledCommandData,
  RecordTraceRowsErasedCommandData,
  RecordTraceRowsEraseFailedCommandData,
} from "../../../eventing/evaluation-lifecycle.events.ts";
import { EvaluationDailyCapService } from "../../../features/execution/services/evaluation-daily-cap.service.ts";
import { EvaluationEditorFlagService } from "../../../features/execution/services/evaluation-editor-flag.service.ts";
import {
  DAILY_CAP_HOLD_TTL_MS,
  dailyCapDayOf,
  toNanoUsd,
} from "../../../rules/evaluation-daily-cap.rules.ts";
import { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";
import { MemoryEvaluationCostRepository } from "../../memory/memory.evaluation-cost.repository.ts";
import { RedisEvaluationDailySpendRepository } from "../redis.evaluation-daily-spend.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const PROJECT = `project-daily-cap-${Date.now()}`;
const CAP = toNanoUsd(1);
const NOW = Date.UTC(2026, 11, 13, 15, 0, 0);
const HOLD = { capNanoUsd: CAP, holdTtlMs: DAILY_CAP_HOLD_TTL_MS };

function keyOf(monitorId: string, day = "2026-12-13") {
  return { projectId: PROJECT, monitorId, day };
}

function lifecycleRecording(capped: RecordOnlineEvaluationCappedCommandData[]) {
  const lifecycle = EvaluationLifecycleService.create();
  lifecycle.connect({
    recordEvaluationRan: recorder<RecordEvaluationRanCommandData>([]),
    recordEvaluationLifecycleCompleted: recorder<RecordEvaluationLifecycleCompletedCommandData>([]),
    recordMonitorErrorRateExceeded: recorder<RecordMonitorErrorRateExceededCommandData>([]),
    recordOnlineEvaluationCapped: recorder(capped),
    recordTraceRowsErased: recorder<RecordTraceRowsErasedCommandData>([]),
    recordBatchWindowSettled: recorder<RecordBatchWindowSettledCommandData>([]),
    recordTraceRowsEraseFailed: recorder<RecordTraceRowsEraseFailedCommandData>([]),
  });
  return lifecycle;
}

function today(): string {
  return dailyCapDayOf(nowEpochMs()).day;
}

function recorder<Payload>(sent: Payload[]): EventingCommandSender<Payload> {
  return {
    send: async (payload) => {
      sent.push(payload);
    },
    sendBatch: async (payloads) => {
      sent.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

describe.skipIf(!redisUrl)("the daily spend counter over Redis", () => {
  let redis: RedisConnection;
  let spend: RedisEvaluationDailySpendRepository;

  function dailyCapOver({
    costs,
    capped = [],
  }: {
    costs: MemoryEvaluationCostRepository;
    capped?: RecordOnlineEvaluationCappedCommandData[];
  }): EvaluationDailyCapService {
    return EvaluationDailyCapService.create({
      spend,
      costs,
      lifecycle: lifecycleRecording(capped),
      editorFlag: EvaluationEditorFlagService.create({
        flags: { isEnabled: async () => true },
        projects: { findOrganizationId: async () => "organization-test" },
      }),
    });
  }

  function totalsOf(monitorId: string, day: string): Promise<Record<string, string>> {
    return redis.hgetall(`evaluation:daily_spend:{${PROJECT}:${monitorId}:${day}}:totals`);
  }

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    spend = RedisEvaluationDailySpendRepository.create({ redis });
  });

  afterAll(async () => {
    const keys = await redis?.keys(`evaluation:daily_spend:{${PROJECT}:*`);
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
  });

  describe("when work done for the evaluation charges a fixed amount", () => {
    it("counts it once per spend id, within the cap, outside the judge call mean", async () => {
      const key = keyOf("monitor-charge");
      await spend.seed({ ...key, spentNanoUsd: toNanoUsd(0.2), calls: 2 });
      const charge = { ...key, nanoUsd: toNanoUsd(0.5), capNanoUsd: CAP, now: NOW };

      const first = await spend.charge({ ...charge, spendId: "investigation-1" });
      const again = await spend.charge({ ...charge, spendId: "investigation-1" });
      const over = await spend.charge({ ...charge, spendId: "investigation-2" });
      const judge = await spend.hold({
        ...key,
        ...HOLD,
        holdId: "evaluation-after-charge",
        spendId: "evaluation-cost:after-charge",
        now: NOW,
      });

      expect([first.kind, again.kind, over.kind]).toEqual(["charged", "counted", "refused"]);
      expect(await totalsOf("monitor-charge", key.day)).toEqual({
        spent: String(toNanoUsd(0.7)),
        calls: "2",
        charged: String(toNanoUsd(0.5)),
      });
      expect(judge).toMatchObject({ kind: "held", heldNanoUsd: toNanoUsd(0.1) });
    });
  });

  describe("when two workers hold for the last of the budget at once", () => {
    /** @scenario "Two workers holding at once cannot both spend the last of the budget" */
    it("grants one hold and refuses the other", async () => {
      const key = keyOf("monitor-race");
      await spend.seed({ ...key, spentNanoUsd: toNanoUsd(0.8), calls: 4 });
      const workerB = RedisEvaluationDailySpendRepository.create({ redis });

      const answers = await Promise.all([
        spend.hold({
          ...key,
          ...HOLD,
          holdId: "evaluation-a",
          spendId: "evaluation-cost:a",
          now: NOW,
        }),
        workerB.hold({
          ...key,
          ...HOLD,
          holdId: "evaluation-b",
          spendId: "evaluation-cost:b",
          now: NOW,
        }),
      ]);

      expect(answers.map((answer) => answer.kind).toSorted()).toEqual(["held", "refused"]);
    });
  });

  describe("when the same cost settles twice", () => {
    /** @scenario "A retried run counts its cost once" */
    it("counts it once", async () => {
      const key = keyOf("monitor-retry");
      await spend.seed({ ...key, spentNanoUsd: 0, calls: 0 });
      await spend.hold({
        ...key,
        ...HOLD,
        holdId: "evaluation-a",
        spendId: "evaluation-cost:a",
        now: NOW,
      });

      for (const holdId of ["evaluation-a", "evaluation-a"]) {
        await spend.settle({
          ...key,
          holdId,
          spendId: "evaluation-cost:a",
          nanoUsd: toNanoUsd(0.3),
        });
      }

      expect(
        await redis.hgetall(`evaluation:daily_spend:{${PROJECT}:monitor-retry:2026-12-13}:totals`),
      ).toEqual({
        spent: String(toNanoUsd(0.3)),
        calls: "1",
      });
    });
  });

  describe("when a hold was never settled", () => {
    /** @scenario "A hold whose worker died lapses" */
    it("stops counting it once its lifetime passed", async () => {
      const key = keyOf("monitor-stale");
      await spend.seed({ ...key, spentNanoUsd: toNanoUsd(0.6), calls: 2 });
      const stale = await spend.hold({
        ...key,
        ...HOLD,
        holdId: "evaluation-dead",
        spendId: "evaluation-cost:dead",
        now: NOW,
      });
      expect(stale).toMatchObject({ kind: "held", heldNanoUsd: toNanoUsd(0.3) });
      const blocked = await spend.hold({
        ...key,
        ...HOLD,
        holdId: "evaluation-b",
        spendId: "evaluation-cost:b",
        now: NOW,
      });
      expect(blocked.kind).toBe("refused");

      const later = await spend.hold({
        ...key,
        ...HOLD,
        holdId: "evaluation-b",
        spendId: "evaluation-cost:b",
        now: NOW + 16 * 60_000,
      });

      expect(later).toMatchObject({ kind: "held", heldNanoUsd: toNanoUsd(0.3) });
    });
  });

  describe("when the UTC day rolls over", () => {
    /** @scenario "The day rolls over at 00:00 UTC" */
    it("holds against a fresh day the morning after the cap was reached", async () => {
      const capped = keyOf("monitor-rollover");
      await spend.seed({ ...capped, spentNanoUsd: CAP, calls: 10 });
      expect(
        (
          await spend.hold({
            ...capped,
            ...HOLD,
            holdId: "evening",
            spendId: "evaluation-cost:evening",
            now: NOW,
          })
        ).kind,
      ).toBe("refused");
      const midnight = Date.UTC(2026, 11, 14, 0, 0, 0);
      const next = keyOf("monitor-rollover", dailyCapDayOf(midnight).day);

      expect(next.day).toBe("2026-12-14");
      expect(
        await spend.hold({
          ...next,
          ...HOLD,
          holdId: "morning",
          spendId: "evaluation-cost:morning",
          now: midnight,
        }),
      ).toEqual({
        kind: "unseeded",
      });
      await spend.seed({ ...next, spentNanoUsd: 0, calls: 0 });
      expect(
        (
          await spend.hold({
            ...next,
            ...HOLD,
            holdId: "morning",
            spendId: "evaluation-cost:morning",
            now: midnight,
          })
        ).kind,
      ).toBe("held");
    });
  });

  describe("when the cap is raised the same day", () => {
    /** @scenario "Raising the cap lets the monitor record a new capped fact that day" */
    it("records one fact per cap", async () => {
      const monitorId = "monitor-raised";
      await spend.seed({ ...keyOf(monitorId, today()), spentNanoUsd: toNanoUsd(2), calls: 8 });
      const capped: RecordOnlineEvaluationCappedCommandData[] = [];
      const dailyCap = dailyCapOver({ costs: MemoryEvaluationCostRepository.create(), capped });
      const refuse = (dailyCapUsd: number, evaluationId: string) =>
        dailyCap.hold({
          data: buildExecuteCommand({ tenantId: PROJECT, evaluatorId: monitorId, evaluationId })
            .data,
          monitor: buildMonitor({ id: monitorId, dailyCapUsd }),
          spendId: `evaluation-cost:${evaluationId}`,
        });

      expect(await refuse(1, "evaluation-first")).toEqual({ kind: "capped" });
      expect(await refuse(1, "evaluation-again")).toEqual({ kind: "capped" });
      expect(await refuse(1.5, "evaluation-raised")).toEqual({ kind: "capped" });

      expect(capped.map((fact) => fact.capUsd)).toEqual([1, 1.5]);
    });
  });

  describe("when a run whose cost was counted is retried", () => {
    /** @scenario "A retried run whose cost was already counted is not refused" */
    it("grants the hold without holding anything and counts the cost once", async () => {
      const key = keyOf("monitor-retried");
      await spend.seed({ ...key, spentNanoUsd: toNanoUsd(0.8), calls: 4 });
      const first = { ...key, ...HOLD, holdId: "evaluation-r", spendId: "evaluation-cost:r" };
      await spend.hold({ ...first, now: NOW });
      await spend.settle({ ...first, nanoUsd: toNanoUsd(0.2) });

      const retried = await spend.hold({ ...first, now: NOW + 1_000 });
      await spend.settle({ ...first, nanoUsd: toNanoUsd(0.2) });

      expect(retried).toEqual({ kind: "held", spentNanoUsd: CAP, heldNanoUsd: 0 });
      expect(
        await redis.hgetall(
          `evaluation:daily_spend:{${PROJECT}:monitor-retried:2026-12-13}:totals`,
        ),
      ).toEqual({
        spent: String(CAP),
        calls: "5",
      });
    });
  });

  describe("when the worker that claimed the capped fact died", () => {
    /** @scenario "A capped fact claim whose worker died is claimed again" */
    it("lets the next refusal claim it once the pending claim lapsed", async () => {
      const key = keyOf("monitor-dead-claim");
      const claim = { ...key, claim: `${CAP}:1`, owner: "a", now: NOW, pendingTtlMs: 300 };

      expect(await spend.claimCappedFact(claim)).toBe(true);
      expect(await spend.claimCappedFact(claim)).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await spend.claimCappedFact(claim)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await spend.confirmCappedFact(claim);

      expect(await spend.claimCappedFact(claim)).toBe(false);
    });

    /** @scenario "A capped fact claim whose worker died is claimed again" */
    it("records the fact on the next refusal once the stalled claim lapsed", async () => {
      const monitorId = "monitor-stalled-claim";
      const monitor = buildMonitor({ id: monitorId, dailyCapUsd: 1 });
      const key = keyOf(monitorId, today());
      await spend.seed({ ...key, spentNanoUsd: CAP, calls: 5 });
      const stalled = {
        ...key,
        claim: `${CAP}:${monitor.updatedAt.getTime()}`,
        owner: "stalled-worker",
        now: nowEpochMs(),
        pendingTtlMs: 300,
      };
      expect(await spend.claimCappedFact(stalled)).toBe(true);
      const capped: RecordOnlineEvaluationCappedCommandData[] = [];
      const dailyCap = dailyCapOver({ costs: MemoryEvaluationCostRepository.create(), capped });
      const refuse = (evaluationId: string) =>
        dailyCap.hold({
          data: buildExecuteCommand({ tenantId: PROJECT, evaluatorId: monitorId, evaluationId })
            .data,
          monitor,
          spendId: `evaluation-cost:${evaluationId}`,
        });

      await refuse("evaluation-while-pending");
      expect(capped).toHaveLength(0);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await refuse("evaluation-after-lapse");
      await refuse("evaluation-after-record");

      expect(capped).toHaveLength(1);
    });

    /** @scenario "A capped fact claim whose worker died is claimed again" */
    it("keeps a confirmed claim when a later claimant gives its own back", async () => {
      const key = keyOf("monitor-claim-race");
      const claim = { ...key, claim: `${CAP}:1`, owner: "a", now: NOW, pendingTtlMs: 300 };
      await spend.claimCappedFact(claim);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await spend.claimCappedFact(claim)).toBe(true);

      await spend.confirmCappedFact(claim);
      await spend.releaseCappedFact(claim);

      expect(await spend.claimCappedFact(claim)).toBe(false);
    });

    /** @scenario "A capped fact claim whose worker died is claimed again" */
    it("keeps another owner's pending claim when a lapsed owner gives its own back", async () => {
      const key = keyOf("monitor-claim-owners");
      const first = { ...key, claim: `${CAP}:1`, owner: "a", now: NOW, pendingTtlMs: 300 };
      const second = { ...first, owner: "b", pendingTtlMs: 60_000 };
      await spend.claimCappedFact(first);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await spend.claimCappedFact(second)).toBe(true);

      await spend.releaseCappedFact(first);

      expect(await spend.claimCappedFact({ ...first, owner: "c" })).toBe(false);
    });
  });

  describe("when the counter for today is missing", () => {
    /** @scenario "A missing counter is seeded from the day's cost rows" */
    it("seeds it from the day's cost rows and refuses past the cap", async () => {
      const costs = MemoryEvaluationCostRepository.create();
      for (const [index, amount] of [0.2, 0.2, 0.2, 0.2, 0.15].entries()) {
        await costs.create({
          id: `evaluation-cost:seed-${index}`,
          projectId: PROJECT,
          isGuardrail: false,
          evaluatorName: "Judge",
          evaluatorId: "monitor-seeded",
          traceId: `trace-${index}`,
          amount,
          currency: "USD",
          capDay: dailyCapDayOf(nowEpochMs()).day,
        });
      }
      const capped: RecordOnlineEvaluationCappedCommandData[] = [];
      const dailyCap = dailyCapOver({ costs, capped });

      const hold = await dailyCap.hold({
        data: buildExecuteCommand({ tenantId: PROJECT, evaluatorId: "monitor-seeded" }).data,
        monitor: buildMonitor({ id: "monitor-seeded", dailyCapUsd: 1 }),
        spendId: "evaluation-cost:seeded",
      });

      const today = dailyCapDayOf(nowEpochMs()).day;
      const totals = await redis.hgetall(
        `evaluation:daily_spend:{${PROJECT}:monitor-seeded:${today}}:totals`,
      );
      expect(totals).toEqual({ spent: String(toNanoUsd(0.95)), calls: "5" });
      expect(hold).toEqual({ kind: "capped" });
      expect(capped).toHaveLength(1);
    });
  });
  describe("when a run held before midnight settles after it", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A run held before midnight counts toward the day it was held" */
    it("counts its cost toward the day of the hold, and seeds each day from its own runs", async () => {
      const costs = MemoryEvaluationCostRepository.create();
      const dailyCap = dailyCapOver({ costs });
      const monitor = buildMonitor({ id: "monitor-midnight", dailyCapUsd: 1 });
      const run = (evaluationId: string) =>
        buildExecuteCommand({ tenantId: PROJECT, evaluatorId: monitor.id, evaluationId }).data;
      vi.useFakeTimers({ toFake: ["Date"] });

      vi.setSystemTime(Date.UTC(2026, 11, 13, 23, 59, 59));
      const evening = await dailyCap.hold({
        data: run("evaluation-evening"),
        monitor,
        spendId: "evaluation-cost:evening",
      });
      expect(evening).toMatchObject({ kind: "held", key: { day: "2026-12-13" } });

      vi.setSystemTime(Date.UTC(2026, 11, 14, 0, 0, 5));
      await costs.create({
        id: "evaluation-cost:evening",
        projectId: PROJECT,
        isGuardrail: false,
        evaluatorName: "Judge",
        evaluatorId: monitor.id,
        traceId: "trace-evening",
        amount: 0.6,
        currency: "USD",
        capDay: "2026-12-13",
      });
      await dailyCap.settle({ hold: evening, costUsd: 0.6 });
      const morning = await dailyCap.hold({
        data: run("evaluation-morning"),
        monitor,
        spendId: "evaluation-cost:morning",
      });

      expect(morning).toMatchObject({ kind: "held", key: { day: "2026-12-14" } });
      expect(await totalsOf(monitor.id, "2026-12-13")).toMatchObject({
        spent: String(toNanoUsd(0.6)),
      });
      expect(await totalsOf(monitor.id, "2026-12-14")).toMatchObject({ spent: "0", calls: "0" });

      const evenings = await redis.keys(
        `evaluation:daily_spend:{${PROJECT}:${monitor.id}:2026-12-13}*`,
      );
      await redis.del(...evenings);
      vi.setSystemTime(Date.UTC(2026, 11, 13, 23, 59, 58));
      await dailyCap.hold({
        data: run("evaluation-late"),
        monitor,
        spendId: "evaluation-cost:late",
      });

      expect(await totalsOf(monitor.id, "2026-12-13")).toMatchObject({
        spent: String(toNanoUsd(0.6)),
        calls: "1",
      });
    });
  });
  describe("when the counter is lost while calls are in flight", () => {
    /** @scenario "A call that settles while the counter is missing is counted by the next seed" */
    it("adds a settle that met no counter unless the seed already read its row", async () => {
      const key = keyOf("monitor-lost-in-flight");
      const settled = (spendId: string, usd: number) =>
        spend.settle({ ...key, holdId: spendId, spendId, nanoUsd: toNanoUsd(usd) });
      await settled("evaluation-cost:read-by-seed", 0.2);
      await settled("evaluation-cost:written-after-read", 0.3);

      await spend.seed({
        ...key,
        spentNanoUsd: toNanoUsd(0.5),
        calls: 3,
        spendIds: ["evaluation-cost:read-by-seed"],
      });
      await settled("evaluation-cost:written-after-read", 0.3);

      expect(await totalsOf("monitor-lost-in-flight", key.day)).toEqual({
        spent: String(toNanoUsd(0.8)),
        calls: "4",
      });
    });

    /** @scenario "A retried run is not counted twice after the counter was seeded again" */
    it("grants the retry of a run the seed counted without holding anything", async () => {
      const key = keyOf("monitor-lost-retry");
      const spendId = "evaluation-cost:settled-before-loss";
      const earlier = Array.from(
        { length: 2_500 },
        (_, index) => `evaluation-cost:earlier-${index}`,
      );
      await spend.seed({
        ...key,
        spentNanoUsd: toNanoUsd(0.4),
        calls: 1,
        spendIds: [...earlier, spendId],
      });

      const retried = await spend.hold({
        ...key,
        capNanoUsd: toNanoUsd(0.4),
        holdTtlMs: DAILY_CAP_HOLD_TTL_MS,
        holdId: "evaluation-retry",
        spendId,
        now: NOW,
      });
      await spend.settle({ ...key, holdId: "evaluation-retry", spendId, nanoUsd: toNanoUsd(0.4) });

      expect(retried).toEqual({ kind: "held", spentNanoUsd: toNanoUsd(0.4), heldNanoUsd: 0 });
      expect(await totalsOf("monitor-lost-retry", key.day)).toEqual({
        spent: String(toNanoUsd(0.4)),
        calls: "1",
      });
    });
  });
  describe("when a seed's staged ids lapse before it runs", () => {
    /** @scenario "A seed that lost its staged ids writes nothing" */
    it("writes no counter, leaves no staging set, and the next hold seeds again", async () => {
      const monitorId = "monitor-lapsed-stage";
      const key = keyOf(monitorId, today());
      const lapsing = new Proxy(redis, {
        get(target, property, receiver) {
          if (property !== "eval") return Reflect.get(target, property, receiver);
          return async (script: string, numKeys: number, ...rest: string[]) => {
            if (numKeys === 4) await target.del(String(rest[3]));
            return target.eval(script, numKeys, ...rest);
          };
        },
      });
      const lapsed = RedisEvaluationDailySpendRepository.create({ redis: lapsing });
      const costs = MemoryEvaluationCostRepository.create();
      await costs.create({
        id: "evaluation-cost:staged-then-lost",
        projectId: PROJECT,
        isGuardrail: false,
        evaluatorName: "Judge",
        evaluatorId: monitorId,
        traceId: "trace-staged",
        amount: 0.4,
        currency: "USD",
        capDay: key.day,
      });

      await expect(
        lapsed.seed({
          ...key,
          spentNanoUsd: toNanoUsd(0.4),
          calls: 1,
          spendIds: ["evaluation-cost:staged-then-lost"],
        }),
      ).rejects.toThrow("lost staged ids");

      expect(await totalsOf(monitorId, key.day)).toEqual({});
      expect(
        await redis.keys(`evaluation:daily_spend:{${PROJECT}:${monitorId}:${key.day}}:seeding:*`),
      ).toEqual([]);

      const next = await dailyCapOver({ costs }).hold({
        data: buildExecuteCommand({
          tenantId: PROJECT,
          evaluatorId: monitorId,
          evaluationId: "evaluation-next",
        }).data,
        monitor: buildMonitor({ id: monitorId, dailyCapUsd: 1 }),
        spendId: "evaluation-cost:next",
      });

      expect(next).toMatchObject({ kind: "held", key: { day: key.day } });
      expect(await totalsOf(monitorId, key.day)).toEqual({
        spent: String(toNanoUsd(0.4)),
        calls: "1",
      });
      expect(
        await redis.sismember(
          `evaluation:daily_spend:{${PROJECT}:${monitorId}:${key.day}}:counted`,
          "evaluation-cost:staged-then-lost",
        ),
      ).toBe(1);
    });
  });
});
