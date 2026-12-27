import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * The daily check store's contract, run against the memory twin always and the Postgres one when
 * `LANGWATCH_TEST_DATABASE_URL` names a test database. ADR-283.
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, describe, expect, it } from "vitest";

import type {
  AuditResultRecord,
  DailyCheckRecord,
  EvaluationDailyCheckRepository,
} from "../evaluation-daily-check.repository.ts";
import { MemoryEvaluationDailyCheckRepository } from "../memory/memory.evaluation-daily-check.repository.ts";
import { PrismaEvaluationDailyCheckRepository } from "../prisma/prisma.evaluation-daily-check.repository.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

type Backend = Readonly<{ repository: () => EvaluationDailyCheckRepository; projectId: string }>;

function contractCases({ repository, projectId }: Backend): void {
  const checkOf = (monitorId: string, over: Partial<DailyCheckRecord> = {}): DailyCheckRecord => ({
    projectId,
    monitorId,
    kind: "thumbs",
    day: "2026-12-20",
    evaluatorVersion: 3,
    compared: 34,
    agreed: 31,
    note: null,
    createdAtMs: NOW,
    ...over,
  });
  const answerOf = (monitorId: string, over: Partial<AuditResultRecord> = {}) => ({
    projectId,
    monitorId,
    evaluationId: `result-${randomUUID()}`,
    traceId: `trace-${randomUUID()}`,
    evaluatorVersion: 3,
    model: "openai/gpt-5.5",
    day: "2026-12-20",
    agreement: "agrees" as const,
    passed: true,
    label: null,
    error: null,
    costUsd: 0.002,
    createdAtMs: NOW,
    ...over,
  });

  /** @scenario "Checks and answers are kept once each in the database" */
  it("keeps a check and an answer once, and the switch for its own evaluation", async () => {
    const monitorId = `monitor-${randomUUID()}`;
    const key = { projectId, monitorId };
    const answer = answerOf(monitorId);

    await repository().saveCheck(checkOf(monitorId));
    await repository().saveCheck(checkOf(monitorId, { compared: 1, agreed: 0 }));
    await repository().saveAuditResult(answer);
    await repository().saveAuditResult({ ...answer, agreement: "differs" });

    expect(await repository().findChecks({ ...key, kind: "thumbs", limit: 5 })).toEqual([
      checkOf(monitorId),
    ]);
    expect(
      await repository().countAgreement({ ...key, evaluatorVersion: 3, sinceMs: NOW }),
    ).toEqual({ compared: 1, agreed: 1 });
    expect(
      await repository().findAuditedIds({ projectId, evaluationIds: [answer.evaluationId, "x"] }),
    ).toEqual([answer.evaluationId]);

    expect(await repository().isRejudgeOn(key)).toBe(false);
    await repository().switchRejudgeOn({ ...key, userId: "ann", nowMs: NOW });
    await repository().switchRejudgeOn({ ...key, userId: "ben", nowMs: NOW });
    expect(await repository().isRejudgeOn(key)).toBe(true);
    expect(await repository().isRejudgeOn({ ...key, projectId: "another" })).toBe(false);
    await repository().switchRejudgeOff({ ...key, projectId: "another" });
    expect(await repository().isRejudgeOn(key)).toBe(true);
    await repository().switchRejudgeOff(key);
    expect(await repository().isRejudgeOn(key)).toBe(false);
  });

  it("lists who was checked by kind and day, and the latest day first", async () => {
    const [one, two] = [`monitor-${randomUUID()}`, `monitor-${randomUUID()}`];
    await repository().saveCheck(checkOf(one, { day: "2026-12-19" }));
    await repository().saveCheck(checkOf(one));
    await repository().saveCheck(
      checkOf(two, { kind: "rejudge", note: "budget", evaluatorVersion: null }),
    );
    const asked = { monitorIds: [one, two], day: "2026-12-20" };

    expect(await repository().findCheckedMonitorIds({ ...asked, kind: "thumbs" })).toEqual([one]);
    expect(await repository().findCheckedMonitorIds({ ...asked, kind: "rejudge" })).toEqual([two]);
    const read = await repository().findChecks({
      projectId,
      monitorId: one,
      kind: "thumbs",
      limit: 1,
    });
    expect(read.map(({ day }) => day)).toEqual(["2026-12-20"]);
    const [rejudge] = await repository().findChecks({
      projectId,
      monitorId: two,
      kind: "rejudge",
      limit: 1,
    });
    expect(rejudge).toMatchObject({ note: "budget", evaluatorVersion: null });
  });

  it("counts the compared answers of one version since a moment", async () => {
    const monitorId = `monitor-${randomUUID()}`;
    const answers = [
      answerOf(monitorId),
      answerOf(monitorId, { agreement: "differs" }),
      answerOf(monitorId, { agreement: "not_compared", error: "no answer" }),
      answerOf(monitorId, { evaluatorVersion: 2 }),
      answerOf(monitorId, { evaluatorVersion: null }),
      answerOf(monitorId, { createdAtMs: NOW - DAY_MS }),
    ];
    for (const answer of answers) await repository().saveAuditResult(answer);

    const count = (evaluatorVersion: number | null) =>
      repository().countAgreement({ projectId, monitorId, evaluatorVersion, sinceMs: NOW });
    expect(await count(3)).toEqual({ compared: 2, agreed: 1 });
    expect(await count(null)).toEqual({ compared: 1, agreed: 1 });
  });

  it("deletes a trace's answers, and everything older than a moment", async () => {
    const monitorId = `monitor-${randomUUID()}`;
    const [erased, kept, old] = [
      answerOf(monitorId),
      answerOf(monitorId),
      answerOf(monitorId, { createdAtMs: NOW - 9_000 * DAY_MS }),
    ];
    for (const answer of [erased, kept, old]) await repository().saveAuditResult(answer);
    await repository().saveCheck(
      checkOf(monitorId, { day: "2002-01-01", createdAtMs: NOW - 9_000 * DAY_MS }),
    );
    await repository().saveCheck(checkOf(monitorId));

    await repository().deleteAuditResultsOfTraces({ projectId, traceIds: [erased.traceId] });
    // Far in the past, so the shared test database loses nothing of another test.
    await repository().deleteBefore({ beforeMs: NOW - 8_000 * DAY_MS });

    const ids = [erased, kept, old].map(({ evaluationId }) => evaluationId);
    expect(await repository().findAuditedIds({ projectId, evaluationIds: ids })).toEqual([
      kept.evaluationId,
    ]);
    const checks = await repository().findChecks({
      projectId,
      monitorId,
      kind: "thumbs",
      limit: 5,
    });
    expect(checks.map(({ day }) => day)).toEqual(["2026-12-20"]);
  });
}

describe("given the memory daily check store", () => {
  const repository = MemoryEvaluationDailyCheckRepository.create();

  contractCases({ repository: () => repository, projectId: "project-1" });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("evaluation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres daily check store", () => {
  const projectId = `project-daily-check-${randomUUID()}`;

  afterAll(async () => {
    try {
      await cleanupTestRows(database(), [
        ["evaluationReviewCheck", { projectId }],
        ["evaluationAuditResult", { projectId }],
        ["evaluationAuditSwitch", { projectId }],
      ]);
    } finally {
      await connection?.closeOnce();
    }
  });

  contractCases({
    repository: () => PrismaEvaluationDailyCheckRepository.create({ prisma: database() }),
    projectId,
  });
});
