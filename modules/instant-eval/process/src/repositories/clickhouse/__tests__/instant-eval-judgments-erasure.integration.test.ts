/** @vitest-environment node */

/**
 * Instant Eval's part of a GDPR erasure (ADR-217): the judgments of an erased trace are deleted,
 * a kept trace's and another project's stay. Needs the migrated ClickHouse the job supplies.
 * @see modules/trace/specs/trace-removal.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseInstantEvalJudgmentsRepository } from "../clickhouse.instant-eval-judgments.repository.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseUrl = testClickHouseUrl();
const tag = randomUUID();
const project = `${tag}-project`;
const otherProject = `${tag}-other`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;

let ch: ClickHouseClient;
let judgments: ClickHouseInstantEvalJudgmentsRepository;

function judgment({ tenantId, traceId }: { tenantId: string; traceId: string }) {
  const at = Date.now();
  return {
    TenantId: tenantId,
    RunId: `${tag}-run`,
    TraceId: traceId,
    QuestionId: "q1",
    ThreadId: "",
    SpanId: "",
    Kind: "boolean",
    Status: "judged" as const,
    Passed: 1,
    Score: null,
    Label: "",
    Probability: null,
    Probabilities: "{}",
    Error: "",
    OccurredAt: at,
    CreatedAt: at,
    UpdatedAt: at,
  };
}

async function countOf({ tenantId, traceId }: { tenantId: string; traceId: string }) {
  const result = await ch.query({
    query: `SELECT toString(count()) AS total FROM instant_eval_judgments
            WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}`,
    query_params: { tenantId, traceId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

describe.skipIf(!clickHouseUrl)(
  "erasing Instant Eval judgments of traces (real ClickHouse)",
  () => {
    beforeAll(async () => {
      ch = createTestClickHouseClient(clickHouseUrl as URL);
      judgments = ClickHouseInstantEvalJudgmentsRepository.create({
        resolveClient: async () => ch,
        clickhouse: {
          command: async ({ sql, params, settings }) =>
            ch.command({
              query: sql,
              ...(params ? { query_params: params } : {}),
              ...(settings ? { clickhouse_settings: settings } : {}),
            }),
        },
      });
      await judgments.insert([
        judgment({ tenantId: project, traceId: erased }),
        judgment({ tenantId: project, traceId: kept }),
      ]);
      await judgments.insert([judgment({ tenantId: otherProject, traceId: erased })]);
    }, 120_000);

    afterAll(async () => {
      if (!ch) return;
      await ch.exec({
        query:
          "ALTER TABLE instant_eval_judgments DELETE WHERE TenantId IN {tenants:Array(String)}",
        query_params: { tenants: [project, otherProject] },
      });
      await ch.close();
    });

    describe("when the project's erased trace is erased, twice", () => {
      /** @scenario The background job erases the trace's rows from storage */
      it("deletes only that trace's judgments in that project", async () => {
        await judgments.eraseTraces({ tenantId: project, traceIds: [erased] });
        await judgments.eraseTraces({ tenantId: project, traceIds: [erased] });

        expect(await countOf({ tenantId: project, traceId: erased })).toBe(0);
        expect(await countOf({ tenantId: project, traceId: kept })).toBe(1);
        expect(await countOf({ tenantId: otherProject, traceId: erased })).toBe(1);
      });
    });
  },
);
