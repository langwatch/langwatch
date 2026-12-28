/** @vitest-environment node */

/**
 * A run's results and samples leave out the judgments of archived and deleted traces (ADR-217 §4).
 * Needs the migrated ClickHouse the job supplies.
 * @see modules/instant-eval/specs/instant-eval-api.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseInstantEvalJudgmentsRepository } from "../clickhouse.instant-eval-judgments.repository.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseUrl = testClickHouseUrl();
const project = `${randomUUID()}-project`;
const runId = "run-removed";
const now = Date.now();
const window = {
  writtenFrom: Temporal.Instant.fromEpochMilliseconds(now - 60_000),
  writtenUntil: Temporal.Instant.fromEpochMilliseconds(now + 60_000),
};

/** Matched, so a sample that prefers matches would pick the removed ones first. */
const REMOVED = ["archived", "deleted"];
/** Not matched; the restored trace was archived first. */
const VISIBLE = ["kept", "restored"];

let ch: ClickHouseClient;
let judgments: ClickHouseInstantEvalJudgmentsRepository;

function judgment(traceId: string) {
  return {
    TenantId: project,
    RunId: runId,
    TraceId: traceId,
    QuestionId: "q1",
    ThreadId: "",
    SpanId: "",
    Kind: "boolean",
    Status: "judged" as const,
    Passed: REMOVED.includes(traceId) ? 1 : 0,
    Score: null,
    Label: "",
    Probability: null,
    Probabilities: "{}",
    Error: "",
    OccurredAt: now,
    CreatedAt: now,
    UpdatedAt: now,
  };
}

async function remove({ traceId, state, at }: { traceId: string; state: string; at: number }) {
  await ch.insert({
    table: "trace_removals",
    values: [{ TenantId: project, TraceId: traceId, State: state, UpdatedAt: new Date(at) }],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0 },
  });
}

describe.skipIf(!clickHouseUrl)(
  "given a run over a kept, an archived, a restored and a deleted trace (real ClickHouse)",
  () => {
    beforeAll(async () => {
      ch = createTestClickHouseClient(clickHouseUrl as URL);
      judgments = ClickHouseInstantEvalJudgmentsRepository.create({
        resolveClient: async () => ch,
      });
      await judgments.insert([...REMOVED, ...VISIBLE].map(judgment));
      await remove({ traceId: "archived", state: "archived", at: now });
      await remove({ traceId: "deleted", state: "deleted", at: now });
      await remove({ traceId: "restored", state: "archived", at: now - 1_000 });
      await remove({ traceId: "restored", state: "restored", at: now });
    }, 120_000);

    afterAll(async () => {
      if (!ch) return;
      for (const table of ["instant_eval_judgments", "trace_removals"]) {
        await ch.command({
          query: `ALTER TABLE ${table} DELETE WHERE TenantId = {project:String}`,
          query_params: { project },
        });
      }
      await ch.close();
    });

    describe("when its results are read a row at a time", () => {
      /** @scenario "A run's results leave out archived and deleted traces" */
      it("pages through the kept and the restored trace alone", async () => {
        const first = await judgments.getPage({ projectId: project, runId, limit: 1, ...window });
        expect(first.judgments.map((row) => row.traceId)).toEqual(["kept"]);
        expect(first.nextCursor).toBeDefined();

        const all = await judgments.getPage({ projectId: project, runId, limit: 10, ...window });
        expect(all.judgments.map((row) => row.traceId)).toEqual(VISIBLE);
      });
    });

    describe("when a sample of two traces is read, matches first", () => {
      /** @scenario "A run's sample is filled with traces that are neither archived nor deleted" */
      it("fills both places with the kept and the restored trace", async () => {
        const sample = await judgments.findSample({
          projectId: project,
          runId,
          traces: 2,
          seed: 7,
          shouldPreferMatched: true,
          ...window,
        });

        expect(sample.map((row) => row.traceId)).toEqual(VISIBLE);
      });
    });
  },
);
