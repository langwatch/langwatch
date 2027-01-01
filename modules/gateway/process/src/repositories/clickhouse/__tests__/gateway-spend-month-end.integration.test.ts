/** @vitest-environment node */

/**
 * A request that runs across a UTC month end, with its outcome stored before its admission: the
 * record stays in one monthly partition, so each month's read counts the request at most once.
 * @see specs/ai-gateway/billing-spend-events.feature
 */

import type { ClickHouseClient } from "@clickhouse/client";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { createTenantId, EventUtils } from "@langwatch/eventing";
import {
  GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import {
  GATEWAY_SPEND_AGGREGATE_TYPE,
  GATEWAY_SPEND_EVENT_VERSION_LATEST,
} from "@langwatch/gateway-process";
import type {
  GatewaySpendAdmittedEvent,
  GatewaySpendConfirmedEvent,
} from "@langwatch/gateway-process";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GatewaySpendFoldProjection,
  type GatewaySpendState,
} from "../../../eventing/gateway-spend.projection.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../clickhouse.gateway-spend-events.repository.ts";
import { startMigratedGatewayClickHouse } from "./support/migrated-clickhouse.harness.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const run = nanoid(8);
const DAY_MS = 24 * 60 * 60 * 1000;
const COST_NANO_USD = 5_000_000;
const now = new Date();
/** The latest UTC month end: inside the table's thirteen months whenever this runs. */
const monthEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
const startedAt = monthEnd - 2_000;
const endedAt = monthEnd + 4_000;

const projection = new GatewaySpendFoldProjection({
  store: {} as FoldProjectionStore<GatewaySpendState>,
});

const attribution = {
  organization_id: `org-${run}`,
  virtual_key_id: `vk-${run}`,
  principal_user_id: "",
  team_id: `team-${run}`,
  end_user_id: "",
  trace_id: "",
  request_type: "chat",
  labels: [] as string[],
  metadata: "",
};

const eventOf = ({ tenantId, requestId }: { tenantId: string; requestId: string }) => ({
  aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
  aggregateId: requestId,
  tenantId: createTenantId(tenantId),
  version: GATEWAY_SPEND_EVENT_VERSION_LATEST,
});

const requestOf = ({ tenantId, requestId }: { tenantId: string; requestId: string }) => ({
  gateway_request_id: requestId,
  tenantId,
  model: "openai/gpt-5-mini",
  model_provider_id: `prov-${run}`,
});

const admitted = (ids: { tenantId: string; requestId: string }) =>
  EventUtils.createEvent<GatewaySpendAdmittedEvent>({
    ...eventOf(ids),
    type: GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
    occurredAt: startedAt,
    data: {
      ...attribution,
      ...requestOf(ids),
      occurred_at: startedAt,
      outcome_carries_attribution: true,
      pod_id: "pod",
      pod_seq: 1,
    },
  });

const confirmed = (ids: { tenantId: string; requestId: string; admittedAt: number }) =>
  EventUtils.createEvent<GatewaySpendConfirmedEvent>({
    ...eventOf(ids),
    type: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
    occurredAt: endedAt,
    data: {
      ...attribution,
      ...requestOf(ids),
      occurred_at: endedAt,
      admitted_at: ids.admittedAt,
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_read_audio_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_tokens: 0,
        cache_creation_1h_tokens: 0,
        input_audio_tokens: 0,
        output_audio_tokens: 0,
        input_chars: 0,
        audio_ms: 0,
        input_image_tokens: 0,
        output_image_tokens: 0,
        image_count: 0,
        web_search_requests: 0,
      },
      cost_nano_usd: COST_NANO_USD,
      rate_version: "catalog@test",
      duration_ms: endedAt - startedAt,
    },
  });

let client: ClickHouseClient;
let repo: ClickHouseGatewaySpendEventsRepository;

/** Folds and stores the outcome, then the admission on top of what was stored. */
async function storeOutcomeFirst(ids: {
  tenantId: string;
  requestId: string;
  admittedAt: number;
}): Promise<void> {
  const { tenantId, requestId } = ids;
  const write = (state: GatewaySpendState) =>
    repo.upsertFromFold([{ tenantId, gatewayRequestId: requestId, state }]);
  const outcome = projection.apply(projection.init(), confirmed(ids));
  await write(outcome);
  await write(projection.apply(outcome, admitted(ids)));
}

/** Rows left once ClickHouse has merged each monthly partition as far as it ever will. */
async function rowsAfterMerges(tenantId: string): Promise<number> {
  const result = await client.query({
    query: `
      SELECT toString(uniqExact(_partition_id, GatewayRequestId)) AS Rows
      FROM gateway_spend
      WHERE TenantId = {tenantId:String}`,
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return Number((await result.json<{ Rows: string }>())[0]?.Rows);
}

async function spendOf({
  tenantId,
  since,
  until,
}: {
  tenantId: string;
  since: number;
  until: number;
}): Promise<{ requests: number; spendUsd: number }> {
  const days = await repo.findDailyKeySpend({ projectIds: [tenantId], since, until });
  return {
    requests: days.reduce((sum, day) => sum + day.requests, 0),
    spendUsd: days.reduce((sum, day) => sum + day.spendUsd, 0),
  };
}

const COUNTED = { requests: 1, spendUsd: COST_NANO_USD / 1_000_000_000 };
const NOT_COUNTED = { requests: 0, spendUsd: 0 };

describe.skipIf(!enabled)("a request across a month end (real ClickHouse)", () => {
  const tenantIds = [`month-end-${run}`, `month-end-undated-${run}`] as const;

  beforeAll(async () => {
    ({ client } = await startMigratedGatewayClickHouse());
    repo = new ClickHouseGatewaySpendEventsRepository(async () => client);
  }, 120_000);

  afterAll(async () => {
    if (!client) return;
    await client.command({
      query: "ALTER TABLE gateway_spend DELETE WHERE TenantId IN ({tenantIds:Array(String)})",
      query_params: { tenantIds },
    });
  }, 120_000);

  /** @scenario A request across a month end counts in one month */
  it("counts in the month it started when the outcome states the admission", async () => {
    const [tenantId] = tenantIds;
    await storeOutcomeFirst({ tenantId, requestId: `req-${run}`, admittedAt: startedAt });

    expect(await rowsAfterMerges(tenantId)).toBe(1);
    expect(await spendOf({ tenantId, since: monthEnd - DAY_MS, until: monthEnd })).toEqual(COUNTED);
    expect(await spendOf({ tenantId, since: monthEnd, until: monthEnd + DAY_MS })).toEqual(
      NOT_COUNTED,
    );
  });

  /** @scenario A request across a month end counts in one month */
  it("counts once when the outcome does not state the admission", async () => {
    const [, tenantId] = tenantIds;
    await storeOutcomeFirst({ tenantId, requestId: `req-${run}`, admittedAt: 0 });

    expect(await rowsAfterMerges(tenantId)).toBe(1);
    expect(await spendOf({ tenantId, since: monthEnd - DAY_MS, until: monthEnd })).toEqual(
      NOT_COUNTED,
    );
    expect(await spendOf({ tenantId, since: monthEnd, until: monthEnd + DAY_MS })).toEqual(COUNTED);
  });
});
