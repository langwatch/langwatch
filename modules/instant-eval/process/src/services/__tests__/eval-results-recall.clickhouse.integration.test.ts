/** @vitest-environment node */

/**
 * A judged query's recall against the migrated eval_results table: a search ask, then a dashboard
 * widget and its reload, with the judge counting what it was sent and spend counting what was
 * recorded. Needs the migrated ClickHouse the running job supplies.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import type { LangWatchQLJudgementCall } from "@langwatch/analytics-contract";
import { type ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  INSTANT_EVAL_PRICING,
  instantEvalSkipped,
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
  type InstantEvalJudgeSpendRecord,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  InstantEvalClassifyRequest,
  InstantEvalJudgeChannel,
} from "../../channels/instant-eval-judging.channel.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseEvalResultsFillRepository } from "../../repositories/clickhouse/clickhouse.eval-results-fill.repository.ts";
import { ClickHouseEvalResultsRepository } from "../../repositories/clickhouse/clickhouse.eval-results.repository.ts";
import { EvalResultsFillService } from "../eval-results-fill.service.ts";
import { EvalResultsRecallService } from "../eval-results-recall.service.ts";
import { InstantEvalJudgeRowsService } from "../instant-eval-judge-rows.service.ts";
import { InstantEvalJudgedSpendService } from "../instant-eval-judged-spend.service.ts";
import { InstantEvalQueryJudgingService } from "../instant-eval-query-judging.service.ts";

const clickHouseUrl = testClickHouseUrl();
const tag = randomUUID();
const PROJECT_ID = `${tag}-project`;
const UPGRADED_PROJECT_ID = `${tag}-upgraded`;
const NEIGHBOUR_PROJECT_ID = `${tag}-neighbour`;
const OLD_TEXT = "a text judged before the copy existed";
const OCCURRED_AT = Date.now() - 24 * 60 * 60 * 1000;
const SKIPPED_TEXT = "a text the judge skips";

const ANNOYED = {
  column: "annoyed",
  function: "eval",
  reads: "probability",
  kind: "boolean",
  threshold: 0.5,
  instructions: "Is the customer annoyed?",
  judgedText: { function: "llm_readable_trace", keyKind: "trace" },
} as LangWatchQLJudgementCall;

/** Answers 0.8 for every text but the skipped one, and keeps the texts it was sent. */
class CountingJudge implements InstantEvalJudgeChannel {
  readonly limits = INSTANT_EVAL_CLASSIFIER_LIMITS;
  readonly pricing = INSTANT_EVAL_PRICING;
  readonly sent: string[] = [];

  async classify(request: InstantEvalClassifyRequest): Promise<InstantEvalJudgement> {
    this.sent.push(request.text);
    if (request.text === SKIPPED_TEXT) return instantEvalSkipped("classifier_key_invalid");
    return {
      verdicts: request.questions.map((question) => ({
        questionId: question.id,
        probability: 0.8,
      })),
      inputTokens: 100,
      isTextTruncated: false,
    };
  }
}

let ch: ClickHouseClient;

/** The routing member over the test server, with its tenant guard, as production builds it. */
const memberOf = (): ClickHouseQueryClient => vendorQueryClient({ vendor: ch, indexes: [] });

function harness({ member }: { member?: ClickHouseQueryClient } = {}) {
  const judge = new CountingJudge();
  const recorded: InstantEvalJudgeSpendRecord[] = [];
  const results = ClickHouseEvalResultsRepository.create({
    resolveClient: async () => ch,
    clickhouse: member ?? {
      command: async ({ sql, params, settings }) =>
        ch.command({
          query: sql,
          ...(params ? { query_params: params } : {}),
          ...(settings ? { clickhouse_settings: settings } : {}),
        }),
    },
  });
  const recall = EvalResultsRecallService.create({
    results,
    peers: {
      isReleased: async () => true,
      judgeModelOf: async () => "langwatch/instant-evals",
      retentionDaysOf: async () => 30,
    },
  });
  const spend = InstantEvalJudgedSpendService.create({
    peers: {
      findOrganizationId: async () => "organization-1",
      judges: createApiFixture<InstantEvalJudgeApi>({
        recordSpend: async (record) => {
          recorded.push(record);
        },
      }),
      runs: { recordSpendBesideBilled: async () => undefined },
      pricing: INSTANT_EVAL_PRICING,
    },
  });
  const queries = InstantEvalQueryJudgingService.create({
    rows: InstantEvalJudgeRowsService.create({ judge, results: recall }),
    budget: {
      reserve: async () => undefined,
      release: async () => undefined,
      forgetSpent: async () => undefined,
    },
    gatewayBudget: { assertWithinGatewayBudget: async () => undefined },
    spend,
    holdPricing: async () => INSTANT_EVAL_PRICING,
    queryTokenBudget: 4_000_000,
    searchRouting: {
      isQueryRouted: async () => false,
      getQueryBounds: async () => ({ outcome: "unbounded" }),
    },
    ownModels: { isOwnDecisionModel: async () => false },
    now: () => Temporal.Instant.fromEpochMilliseconds(Date.now()),
  });
  return { judge, recorded, queries };
}

/** One row per trace, as hydration hands them over: the trace, its time and its text. */
function rowsOf(texts: Readonly<Record<string, string>>): Record<string, unknown>[] {
  return Object.entries(texts).map(([trace, text]) => ({
    TraceId: `${tag}-${trace}`,
    OccurredAt: OCCURRED_AT,
    annoyed: text,
  }));
}

describe.skipIf(!clickHouseUrl)("recall over eval_results (real ClickHouse)", () => {
  beforeAll(() => {
    ch = createTestClickHouseClient(clickHouseUrl as URL);
  });

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["eval_results", "eval_results_by_question"]) {
      await ch.command({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId IN {tenants:Array(String)}`,
        query_params: { tenants: [PROJECT_ID, UPGRADED_PROJECT_ID, NEIGHBOUR_PROJECT_ID] },
      });
    }
    await ch.command({
      query: "ALTER TABLE trace_removals DELETE WHERE TenantId IN {tenants:Array(String)}",
      query_params: { tenants: [UPGRADED_PROJECT_ID, NEIGHBOUR_PROJECT_ID] },
    });
    await ch.close();
  });

  describe("given a search ask that judged one trace and a skipped one", () => {
    describe("when a dashboard widget asks of them and a new trace, then reloads", () => {
      /** @scenario "A dashboard widget and its reload reuse what a search ask kept" */
      it("judges only the new trace once, records its spend once and answers the same verdicts", async () => {
        const { judge, recorded, queries } = harness();
        const widget = { kind: "dashboard" as const, id: `${tag}-widget` };

        const asked = await queries.judgeQuery({
          projectId: PROJECT_ID,
          judgements: [ANNOYED],
          rows: rowsOf({ a: "where is my parcel", skip: SKIPPED_TEXT }),
        });
        expect(judge.sent).toEqual(["where is my parcel", SKIPPED_TEXT]);
        expect(asked.skipped).toEqual({ classifier_key_invalid: 1 });
        expect(recorded).toHaveLength(1);

        judge.sent.length = 0;
        const first = await queries.judgeQuery({
          projectId: PROJECT_ID,
          judgements: [ANNOYED],
          rows: rowsOf({ b: "thanks, all good", a: "where is my parcel", skip: SKIPPED_TEXT }),
          source: widget,
        });
        expect(judge.sent.toSorted()).toEqual([SKIPPED_TEXT, "thanks, all good"].toSorted());
        expect(recorded).toHaveLength(2);

        judge.sent.length = 0;
        const reload = await queries.judgeQuery({
          projectId: PROJECT_ID,
          judgements: [ANNOYED],
          rows: rowsOf({ a: "where is my parcel", b: "thanks, all good", skip: SKIPPED_TEXT }),
          source: widget,
        });
        expect(judge.sent).toEqual([SKIPPED_TEXT]);
        expect(recorded).toHaveLength(2);

        const verdictOf = (rows: readonly Record<string, unknown>[], trace: string) =>
          rows.find((row) => row.TraceId === `${tag}-${trace}`)?.annoyed;
        expect(verdictOf(asked.rows, "a")).toBe(0.8);
        expect(verdictOf(first.rows, "a")).toBe(0.8);
        expect(verdictOf(reload.rows, "a")).toBe(0.8);
        expect(verdictOf(reload.rows, "b")).toBe(verdictOf(first.rows, "b"));
        expect(verdictOf(reload.rows, "skip") ?? null).toBeNull();
      });
    });
  });

  describe("given a text judged before eval_results_by_question existed", () => {
    /** Deletes with every replica waited for, so the next read sees the delete. */
    const deleteWhere = async ({ table, where }: { table: string; where: string }) =>
      ch.command({
        query: `ALTER TABLE ${table} DELETE WHERE ${where}`,
        query_params: { tenant: UPGRADED_PROJECT_ID },
        clickhouse_settings: { mutations_sync: "2" },
      });
    const verdictOf = (rows: readonly Record<string, unknown>[]) =>
      rows.find((row) => row.TraceId === `${tag}-old`)?.annoyed;
    const askOld = async () => {
      const run = harness({ member: memberOf() });
      const answer = await run.queries.judgeQuery({
        projectId: UPGRADED_PROJECT_ID,
        judgements: [ANNOYED],
        rows: rowsOf({ old: OLD_TEXT }),
      });
      return { ...run, answer };
    };

    beforeAll(async () => {
      const first = await askOld();
      if (first.judge.sent.length !== 1) throw new Error("the first ask judged nothing");
      // As if judged before 00148: the row is in eval_results only, and no server is filled.
      await deleteWhere({ table: "eval_results_by_question", where: "TenantId = {tenant:String}" });
      await deleteWhere({ table: "eval_results_by_question", where: "TenantId = ''" });
    }, 120_000);

    afterAll(async () => {
      await deleteWhere({ table: "eval_results_by_question", where: "TenantId = ''" });
    });

    /** @scenario "A text judged before the copy existed is recalled before the fill step finishes" */
    it("recalls it from eval_results before the fill step runs, with no judge call", async () => {
      const { judge, recorded, answer } = await askOld();

      expect(judge.sent).toEqual([]);
      expect(recorded).toEqual([]);
      expect(verdictOf(answer.rows)).toBe(0.8);
    });

    /** @scenario "A text judged before the copy existed is recalled from the copy once filled" */
    it("recalls it from the copy alone once the fill step marks the server filled", async () => {
      const copies = ClickHouseEvalResultsFillRepository.create({ clickhouse: memberOf() });
      await EvalResultsFillService.create({ copies }).fill({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        onProgress: () => Promise.resolve(),
      });
      expect(await copies.isFilled({ target: { key: "shared" } })).toBe(true);
      // Gone from eval_results, so only the copy can answer.
      await deleteWhere({ table: "eval_results", where: "TenantId = {tenant:String}" });

      const { judge, recorded, answer } = await askOld();

      expect(judge.sent).toEqual([]);
      expect(recorded).toEqual([]);
      expect(verdictOf(answer.rows)).toBe(0.8);
    });

    /** @scenario "A trace erased while the results fill copies is gone from the copy once marked" */
    it("sweeps from the marked copy a trace the previous release erased from eval_results alone", async () => {
      const erasedTrace = `${tag}-erased`;
      for (const projectId of [UPGRADED_PROJECT_ID, NEIGHBOUR_PROJECT_ID]) {
        await harness().queries.judgeQuery({
          projectId,
          judgements: [ANNOYED],
          rows: rowsOf({ erased: "a trace erased during the rollout" }),
        });
      }
      // The previous release's erasure: a 'deleted' marker, and a delete from eval_results only.
      const now = new Date().toISOString();
      await ch.insert({
        table: "trace_removals",
        values: [
          {
            TenantId: UPGRADED_PROJECT_ID,
            TraceId: erasedTrace,
            State: "deleted",
            OccurredAt: now,
            RemovedAt: now,
            RemovedByUserId: `${tag}-user`,
            UpdatedAt: now,
          },
        ],
        format: "JSONEachRow",
      });
      await deleteWhere({ table: "eval_results", where: `TenantId = {tenant:String}` });
      const copiedOf = async (tenant: string) => {
        const result = await ch.query({
          query:
            "SELECT count() AS rows FROM eval_results_by_question " +
            "WHERE TenantId = {tenant:String} AND TraceId = {trace:String}",
          query_params: { tenant, trace: erasedTrace },
          format: "JSONEachRow",
        });
        const [row] = await result.json<{ rows: string }>();
        return Number(row?.rows ?? 0);
      };
      expect(await copiedOf(UPGRADED_PROJECT_ID)).toBeGreaterThan(0);

      const copies = ClickHouseEvalResultsFillRepository.create({ clickhouse: memberOf() });
      expect(await copies.isFilled({ target: { key: "shared" } })).toBe(true);
      await EvalResultsFillService.create({ copies }).fill({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        onProgress: () => Promise.resolve(),
      });

      expect(await copiedOf(UPGRADED_PROJECT_ID)).toBe(0);
      expect(await copiedOf(NEIGHBOUR_PROJECT_ID)).toBeGreaterThan(0);
    });

    /** @scenario "A retention the previous release restamped reaches the copy" */
    it("gives the marked copy the retention the previous release restamped in eval_results", async () => {
      await harness().queries.judgeQuery({
        projectId: NEIGHBOUR_PROJECT_ID,
        judgements: [ANNOYED],
        rows: rowsOf({ kept: "a text kept longer after the rollout" }),
      });
      // The previous release's retroactive retention: eval_results alone, to 90 days.
      await ch.command({
        query:
          "ALTER TABLE eval_results UPDATE _retention_days = 90 WHERE TenantId = {tenant:String}",
        query_params: { tenant: NEIGHBOUR_PROJECT_ID },
        clickhouse_settings: { mutations_sync: "2" },
      });
      const retentionsOf = async () => {
        const result = await ch.query({
          query:
            "SELECT DISTINCT _retention_days AS days FROM eval_results_by_question " +
            "WHERE TenantId = {tenant:String}",
          query_params: { tenant: NEIGHBOUR_PROJECT_ID },
          format: "JSONEachRow",
        });
        return (await result.json<{ days: number }>()).map((row) => Number(row.days));
      };
      expect(await retentionsOf()).toEqual([30]);

      const copies = ClickHouseEvalResultsFillRepository.create({ clickhouse: memberOf() });
      await EvalResultsFillService.create({ copies }).fill({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        onProgress: () => Promise.resolve(),
      });

      expect(await retentionsOf()).toEqual([90]);
    });
  });
});
