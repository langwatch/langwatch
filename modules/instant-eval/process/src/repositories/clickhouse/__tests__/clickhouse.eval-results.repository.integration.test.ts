/** @vitest-environment node */

/**
 * `eval_results` against the migrated table: recall answers the tenant's latest judged row of a
 * key, the trace read each cell's latest result, and judged rows are counted. Needs the migrated
 * ClickHouse the running job supplies.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EVAL_RESULTS_KEY_VERSION } from "../../../rules/eval-results-key.rules.ts";
import type { EvalResultRecord } from "../../eval-results.repository.ts";
import { ClickHouseEvalResultsRepository } from "../clickhouse.eval-results.repository.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseUrl = testClickHouseUrl();
const DAY_MS = 24 * 60 * 60 * 1000;
const tag = randomUUID();
const tenant = `${tag}-tenant`;
const other = `${tag}-other`;
const drawer = `${tag}-drawer`;
const tied = `${tag}-tied`;
const removal = `${tag}-removal`;
const busy = `${tag}-busy`;
const now = Date.now();
const occurredAt = now - 2 * DAY_MS;
const JUDGE = "langwatch/instant-evals";
const KEY = { traceId: `${tag}-trace`, spanId: "", questionHash: "question", inputHash: "input" };

let ch: ClickHouseClient;
let results: ClickHouseEvalResultsRepository;

function row(overrides: Partial<EvalResultRecord> = {}): EvalResultRecord {
  return {
    TenantId: tenant,
    TraceId: KEY.traceId,
    SpanId: KEY.spanId,
    QuestionHash: KEY.questionHash,
    Question: "Is the customer annoyed?",
    Kind: "boolean",
    JudgeModel: JUDGE,
    InputHash: KEY.inputHash,
    JudgedColumn: "llm_readable_trace",
    KeyVersion: EVAL_RESULTS_KEY_VERSION,
    Source: "ask",
    SourceId: "query:1",
    Status: "judged",
    Score: null,
    Label: "",
    Probability: 0.5,
    Probabilities: "",
    Error: "",
    OccurredAt: occurredAt,
    JudgedAt: now - DAY_MS,
    UpdatedAt: now - DAY_MS,
    _retention_days: 30,
    ...overrides,
  };
}

describe.skipIf(!clickHouseUrl)("eval_results (real ClickHouse)", () => {
  beforeAll(async () => {
    ch = createTestClickHouseClient(clickHouseUrl as URL);
    results = ClickHouseEvalResultsRepository.create({
      resolveClient: async () => ch,
      clickhouse: vendorQueryClient({ vendor: ch, indexes: [] }),
    });
    await results.insert([
      row({ SourceId: "run-a", JudgedAt: now - 3 * DAY_MS, Probability: 0.1 }),
      row({ SourceId: "run-b", JudgedAt: now - DAY_MS, UpdatedAt: now - DAY_MS, Probability: 0.2 }),
      row({
        SourceId: "run-c",
        JudgedAt: now - DAY_MS,
        UpdatedAt: now - DAY_MS,
        Probability: 0.3,
        InputOriginalTokens: 900,
        InputFittedTokens: 500,
      }),
      row({ SourceId: "query:9", JudgedAt: now, Status: "failed", Probability: null }),
      row({ SourceId: "query:8", JudgedAt: now, JudgeModel: "azure/decisions:gpt-6-luna" }),
    ]);
    await results.insert([row({ TenantId: other, SourceId: "query:7", JudgedAt: now })]);
    await results.insert([
      row({ TenantId: drawer, SourceId: "query:1", JudgedAt: now - 2 * DAY_MS, Probability: 0.4 }),
      row({
        TenantId: drawer,
        SourceId: "query:2",
        JudgedAt: now,
        Status: "failed",
        Probability: null,
      }),
      row({
        TenantId: drawer,
        SourceId: "run-1",
        JudgedColumn: "output",
        Status: "skipped",
        Probability: null,
      }),
      row({ TenantId: drawer, Source: "monitor", SourceId: "monitor-1", JudgedColumn: "monitor" }),
      row({ TenantId: drawer, SpanId: "span-x", KeyVersion: EVAL_RESULTS_KEY_VERSION + 1 }),
    ]);
    await results.insert([
      row({
        TenantId: tied,
        SourceId: "run-x",
        JudgedAt: now - 2 * DAY_MS,
        UpdatedAt: now + DAY_MS,
      }),
      row({ TenantId: tied, SourceId: "run-y", JudgedAt: now - DAY_MS, UpdatedAt: now }),
      row({ TenantId: tied, SourceId: "run-z", JudgedAt: now - DAY_MS, UpdatedAt: now - DAY_MS }),
    ]);
  }, 120_000);

  afterAll(async () => {
    if (!ch) return;
    await ch.exec({
      query: "ALTER TABLE eval_results DELETE WHERE TenantId IN ({tenants:Array(String)})",
      query_params: { tenants: [tenant, other, drawer, tied, busy] },
    });
    await ch.exec({
      query:
        "ALTER TABLE eval_results_by_question DELETE WHERE TenantId IN ({tenants:Array(String)})",
      query_params: { tenants: [tenant, other, drawer, tied, busy] },
    });
    await ch.close();
  });

  describe("given judged, failed and other-tenant rows in eval_results", () => {
    describe("when a key is recalled", () => {
      /** @scenario "Kept results are recalled from ClickHouse by their key" */
      it("answers only the tenant's latest judged row of that key, and counts judged rows", async () => {
        const recalled = await results.findLatestJudged({
          tenantId: tenant,
          judgeModel: JUDGE,
          keyVersion: EVAL_RESULTS_KEY_VERSION,
          keys: [KEY, { ...KEY, inputHash: "nothing kept" }],
          occurredFrom: occurredAt - DAY_MS,
          occurredUntil: occurredAt + DAY_MS,
        });

        expect(recalled).toEqual([
          {
            ...KEY,
            sourceId: "run-c",
            score: null,
            label: null,
            probability: 0.3,
            probabilities: null,
            textFitting: { originalTokens: 900, fittedTokens: 500 },
            judgedAt: now - DAY_MS,
            updatedAt: now - DAY_MS,
          },
        ]);
        await expect(results.countJudged({ projectIds: [tenant] })).resolves.toBe(4);
        await expect(
          results.countJudged({ projectIds: [tenant], since: now - 2 * DAY_MS }),
        ).resolves.toBe(3);
      });
    });

    describe("when one question is recalled over traces spread across a busy tenant", () => {
      /** @scenario Recall reads the copy of eval_results sorted by question */
      it("reads eval_results_by_question by its question-first key, filled by the view", async () => {
        const traces = 20_000;
        const questions = 10;
        await ch.command({
          query: `
            INSERT INTO eval_results
              (TenantId, TraceId, QuestionHash, Question, Kind, JudgeModel, InputHash, JudgedColumn,
               KeyVersion, Source, SourceId, Status, Probability, OccurredAt, JudgedAt, UpdatedAt,
               _retention_days)
            SELECT {busy:String}, concat('trace-', toString(number % ${traces})),
              concat('question-', toString(intDiv(number, ${traces}))), 'q', 'boolean', {judge:String},
              concat('input-', toString(number % ${traces})), 'llm_readable_trace', {keyVersion:UInt16},
              'run', 'run-1', 'judged', 0.5, fromUnixTimestamp64Milli({occurredAt:Int64}),
              fromUnixTimestamp64Milli({now:Int64}), fromUnixTimestamp64Milli({now:Int64}), 30
            FROM numbers(${traces * questions})`,
          query_params: {
            busy,
            judge: JUDGE,
            keyVersion: EVAL_RESULTS_KEY_VERSION,
            occurredAt,
            now,
          },
        });
        const asked = Array.from({ length: 200 }, (_, i) => `${i * (traces / 200)}`);
        let recallRead: Parameters<ClickHouseClient["query"]>[0] | undefined;
        const recording = new Proxy(ch, {
          get: (target, property, receiver) =>
            property === "query"
              ? (params: Parameters<ClickHouseClient["query"]>[0]) => {
                  recallRead = params;
                  return target.query(params);
                }
              : Reflect.get(target, property, receiver),
        });
        const capturing = ClickHouseEvalResultsRepository.create({
          resolveClient: async () => recording,
        });
        const recalled = await capturing.findLatestJudged({
          tenantId: busy,
          judgeModel: JUDGE,
          keyVersion: EVAL_RESULTS_KEY_VERSION,
          keys: asked.map((n) => ({
            traceId: `trace-${n}`,
            spanId: "",
            questionHash: "question-3",
            inputHash: `input-${n}`,
          })),
          occurredFrom: occurredAt - DAY_MS,
          occurredUntil: occurredAt + DAY_MS,
        });
        expect(recalled).toHaveLength(asked.length);

        const plan = await ch.query({
          query: `EXPLAIN indexes = 1 ${recallRead?.query}`,
          query_params: recallRead?.query_params,
          format: "TabSeparatedRaw",
        });
        const text = await plan.text();
        expect(text).toMatch(/ReadFromMergeTree \(\w+\.eval_results_by_question\)/);
        expect(text).toMatch(/Keys:\s+TenantId\s+QuestionHash\s+JudgeModel\s+TraceId/);
      });
    });

    describe("when two judged rows of the key share a JudgedAt", () => {
      /** @scenario "Kept results are recalled from ClickHouse by their key" */
      it("picks the later UpdatedAt where JudgedAt ties, before the greater SourceId", async () => {
        const recalled = await results.findLatestJudged({
          tenantId: tied,
          judgeModel: JUDGE,
          keyVersion: EVAL_RESULTS_KEY_VERSION,
          keys: [KEY],
          occurredFrom: occurredAt - DAY_MS,
          occurredUntil: occurredAt + DAY_MS,
        });

        expect(recalled).toEqual([
          expect.objectContaining({ sourceId: "run-y", judgedAt: now - DAY_MS, updatedAt: now }),
        ]);
      });
    });

    describe("when the window misses the trace's time", () => {
      it("answers nothing", async () => {
        await expect(
          results.findLatestJudged({
            tenantId: tenant,
            judgeModel: JUDGE,
            keyVersion: EVAL_RESULTS_KEY_VERSION,
            keys: [KEY],
            occurredFrom: occurredAt + DAY_MS,
            occurredUntil: occurredAt + 2 * DAY_MS,
          }),
        ).resolves.toEqual([]);
      });
    });
  });

  describe("given a trace with judged, failed, skipped, monitor and retired rows", () => {
    describe("when the trace is read", () => {
      /** @scenario "A trace's kept results are read from ClickHouse by the trace" */
      it("answers each cell's latest judged row, else its latest failed or skipped one", async () => {
        const read = await results.findLatestByTrace({
          tenantId: drawer,
          traceId: KEY.traceId,
          keyVersion: EVAL_RESULTS_KEY_VERSION,
          occurredFrom: occurredAt - DAY_MS,
          occurredUntil: occurredAt + DAY_MS,
        });

        expect(read).toEqual([
          {
            spanId: "",
            questionHash: KEY.questionHash,
            judgedColumn: "output",
            question: "Is the customer annoyed?",
            kind: "boolean",
            status: "skipped",
            probability: null,
            score: null,
            label: null,
            judgeModel: JUDGE,
            source: "ask",
            sourceId: "run-1",
            judgedAt: now - DAY_MS,
            updatedAt: now - DAY_MS,
          },
          expect.objectContaining({
            judgedColumn: "llm_readable_trace",
            status: "judged",
            sourceId: "query:1",
            probability: 0.4,
            judgedAt: now - 2 * DAY_MS,
          }),
        ]);
      });
    });
  });

  describe("given a project with a result on two traces and a result on each in another project", () => {
    const erased = { traceId: `${tag}-erased` };
    const kept = { traceId: `${tag}-kept` };
    const elsewhere = `${removal}-other`;
    const read = ({ tenantId, traceId }: { tenantId: string; traceId: string }) =>
      results.findLatestByTrace({
        tenantId,
        traceId,
        keyVersion: EVAL_RESULTS_KEY_VERSION,
        occurredFrom: occurredAt - DAY_MS,
        occurredUntil: occurredAt + DAY_MS,
      });
    const recall = ({ tenantId, traceId }: { tenantId: string; traceId: string }) =>
      results.findLatestJudged({
        tenantId,
        judgeModel: JUDGE,
        keyVersion: EVAL_RESULTS_KEY_VERSION,
        keys: [{ ...KEY, traceId }],
        occurredFrom: occurredAt - DAY_MS,
        occurredUntil: occurredAt + DAY_MS,
      });

    beforeAll(async () => {
      for (const tenantId of [removal, elsewhere]) {
        await results.insert([
          row({ TenantId: tenantId, TraceId: erased.traceId }),
          row({ TenantId: tenantId, TraceId: kept.traceId }),
        ]);
      }
    });

    afterAll(async () => {
      for (const table of ["eval_results", "eval_results_by_question"]) {
        await ch.command({
          query: `ALTER TABLE ${table} DELETE WHERE TenantId IN {tenants:Array(String)}`,
          query_params: { tenants: [removal, elsewhere] },
        });
      }
      await ch.command({
        query: "ALTER TABLE trace_removals DELETE WHERE TenantId = {tenant:String}",
        query_params: { tenant: removal },
      });
    });

    /** @scenario An archived trace's Instant Evals results are hidden with it */
    it("hides a removed trace's results before they are erased", async () => {
      const traceId = `${tag}-archived`;
      await results.insert([row({ TenantId: removal, TraceId: traceId })]);
      expect(await read({ tenantId: removal, traceId })).toHaveLength(1);

      await ch.insert({
        table: "trace_removals",
        values: [{ TenantId: removal, TraceId: traceId, State: "archived" }],
        format: "JSONEachRow",
      });

      expect(await read({ tenantId: removal, traceId })).toEqual([]);
    });

    /** @scenario The background job erases the trace's rows from storage */
    it("erases only that trace's results in that project, and again without failing", async () => {
      await results.eraseTraces({ tenantId: removal, traceIds: [erased.traceId] });
      await results.eraseTraces({ tenantId: removal, traceIds: [erased.traceId] });

      expect(await read({ tenantId: removal, ...erased })).toEqual([]);
      expect(await read({ tenantId: removal, ...kept })).toHaveLength(1);
      expect(await read({ tenantId: elsewhere, ...erased })).toHaveLength(1);
      expect(await recall({ tenantId: removal, ...erased })).toEqual([]);
      expect(await recall({ tenantId: removal, ...kept })).toHaveLength(1);
      expect(await recall({ tenantId: elsewhere, ...erased })).toHaveLength(1);
    });
  });
});
