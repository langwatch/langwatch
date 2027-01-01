/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * A GDPR erasure of gateway spend (ADR-217) over the migrated ClickHouse: the end user leaves the
 * rows and events of the erased trace, and no amount, usage figure or budget total changes.
 */
import { randomUUID } from "node:crypto";

import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { EventSourcing, PipelineEventStore } from "@langwatch/eventing";
import {
  createEventingRetentionConfiguration,
  type EventingClickHouseClient,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import {
  GATEWAY_SPEND_AGGREGATE_TYPE,
  GATEWAY_SPEND_PIPELINE_NAME,
} from "../../eventing/gateway-spend-commands.process.ts";
import { EventingGatewaySpendAdapter } from "../../eventing/gateway-spend.pipeline.ts";
import { GatewayErasedSpendService } from "../../features/spend/services/gateway-erased-spend.service.ts";
import {
  type MigratedClickHouse,
  startMigratedGatewayClickHouse,
} from "../../repositories/clickhouse/__tests__/support/migrated-clickhouse.harness.ts";
import { GatewayBudgetClickHouseRepository } from "../../repositories/clickhouse/clickhouse.gateway-budget.repository.ts";
import { GATEWAY_ID_INDEXES } from "../../repositories/clickhouse/clickhouse.gateway-id-indexes.database.ts";
import { ClickHouseGatewaySession } from "../../repositories/clickhouse/clickhouse.gateway-session.store.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../../repositories/clickhouse/clickhouse.gateway-spend-events.repository.ts";
import { GatewaySpendErasureService } from "../gateway-spend-erasure.service.ts";
import {
  admission,
  confirmation,
  REQUEST_COST_NANO_USD,
  type SpendRequest,
} from "./support/gateway-spend-request.fixture.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const DAY_MS = 24 * 60 * 60 * 1000;
const at = nowInstant().epochMilliseconds - 60_000;
const END_USER = `person-${randomUUID()}`;

describe.skipIf(!enabled)("erasing the end user from gateway spend (real ClickHouse)", () => {
  let migrated: MigratedClickHouse;

  beforeAll(async () => {
    migrated = await startMigratedGatewayClickHouse();
  }, 600_000);

  afterAll(async () => {
    await migrated?.client.close();
  });

  async function select<Row>(query: string, params: Record<string, unknown>): Promise<Row[]> {
    const result = await migrated.client.query({
      query,
      query_params: params,
      format: "JSONEachRow",
    });
    return result.json<Row>();
  }

  /** One tenant with two requests of the erased trace and one of another, all by one person. */
  async function seeded() {
    const tenantId = `test-spend-erasure-${randomUUID()}`;
    const routed = vendorQueryClient({ vendor: migrated.client, indexes: GATEWAY_ID_INDEXES });
    const resolve = async (tenant: string) =>
      ClickHouseGatewaySession.create({ clickhouse: routed, tenantId: tenant });
    const spend = ClickHouseGatewaySpendEventsRepository.create(resolve, routed);
    const budgets = GatewayBudgetClickHouseRepository.create(resolve);

    const client: EventingClickHouseClient = {
      query: ({ query, query_params, format }) =>
        migrated.client.query({ query, query_params, format }),
      insert: ({ table, values, format }) =>
        migrated.client.insert({ table, values: [...values], format }),
    };
    const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });
    const log = EventingClickHouseEventStore.create({
      repository: EventingClickHouseEventRepository.create({
        resolveClient: async () => client,
        retention,
        erasureClient: routed,
      }),
      retention,
    });
    const runtime = new EventSourcing({ eventStore: log });
    const erasedTraces = new ErasedTraces();
    const pipeline = runtime.register(
      EventingGatewaySpendAdapter.create({
        spendEvents: spend,
        erasedSpend: GatewayErasedSpendService.create({ traces: erasedTraces.api }),
      }).buildProcessing(),
    );
    const spendEvents = PipelineEventStore.create({
      pipeline: GATEWAY_SPEND_PIPELINE_NAME,
      log: () => log,
      refold: () => (input) => runtime.refoldAggregates(input),
    });
    spendEvents.bindTo({ aggregate: { type: GATEWAY_SPEND_AGGREGATE_TYPE } });

    const requests: SpendRequest[] = [
      { tenantId, requestId: "request-1", traceId: "trace-erased", endUserId: END_USER, at },
      { tenantId, requestId: "request-2", traceId: "trace-erased", endUserId: END_USER, at },
      { tenantId, requestId: "request-kept", traceId: "trace-kept", endUserId: END_USER, at },
    ];
    const charge = async (request: SpendRequest) => {
      await pipeline.commands.admitSpend?.send(admission(request));
      await vi.waitFor(async () => expect(await statusOf(request)).toBe("admitted"), 20_000);
      await pipeline.commands.confirmSpend?.send(confirmation(request));
      await vi.waitFor(async () => expect(await statusOf(request)).toBe("confirmed"), 20_000);
    };
    for (const request of requests) {
      await charge(request);
      await budgets.insertDebit([
        {
          tenantId,
          budgetId: "budget-1",
          scope: "PROJECT",
          scopeId: tenantId,
          window: "DAY",
          virtualKeyId: "vk-1",
          gatewayRequestId: request.requestId,
          amountNanoUsd: REQUEST_COST_NANO_USD,
          tokensInput: 100,
          tokensOutput: 20,
          tokensCacheRead: 0,
          tokensCacheWrite: 0,
          model: "openai/gpt-5-mini",
          durationMs: 1,
          status: "SUCCESS",
          occurredAt: nowInstant(),
        },
      ]);
    }

    async function statusOf({ requestId }: SpendRequest) {
      const row = await spend.findForFold({ tenantId, gatewayRequestId: requestId });
      return row?.status;
    }

    const service = GatewaySpendErasureService.create({
      rows: spend,
      foldCache: { evict: async () => {} },
    });
    service.bindSpendEvents(spendEvents);

    const window = { tenantIds: [tenantId], fromMs: at - DAY_MS, toMs: at + DAY_MS };
    return {
      tenantId,
      spend,
      runtime,
      chargeLate: () => charge({ ...requests[0]!, requestId: "request-late" }),
      markDeleted: () =>
        erasedTraces.deleteForever({ projectId: tenantId, traceId: "trace-erased" }),
      erase: () => service.eraseTraces({ tenantId, traceIds: ["trace-erased"] }),
      /** Every stored version of every row, merged or not, that names the person anywhere. */
      rowsNaming: async () => {
        const rows = await select<{ id: string }>(
          `SELECT DISTINCT GatewayRequestId AS id FROM gateway_spend
            WHERE TenantId = {tenantId:String}
              AND position(concat(EndUserId, Metadata, toString(Labels), toString(MetadataMap)),
                           {text:String}) > 0
            ORDER BY id`,
          { tenantId, text: END_USER },
        );
        return rows.map((row) => row.id);
      },
      eventsNaming: async () => {
        const rows = await select<{ id: string }>(
          `SELECT DISTINCT AggregateId AS id FROM event_log
            WHERE TenantId = {tenantId:String} AND position(EventPayload, {text:String}) > 0
            ORDER BY id`,
          { tenantId, text: END_USER },
        );
        return rows.map((row) => row.id);
      },
      /** What billing, budgets and deduplication read: everything but the caller's own fields. */
      figures: async () => ({
        rows: await select(
          `SELECT * EXCEPT (EndUserId, Metadata, Labels) FROM gateway_spend FINAL
            WHERE TenantId = {tenantId:String} ORDER BY GatewayRequestId`,
          { tenantId },
        ),
        byKey: (await spend.readSpendSummaries({ ...window, groupBy: ["virtual_key"] })).rows,
        ledger: await select(
          `SELECT * FROM gateway_budget_ledger_events FINAL
            WHERE TenantId = {tenantId:String} ORDER BY GatewayRequestId`,
          { tenantId },
        ),
        budgetTotals: await select(
          `SELECT BudgetId, ScopeId, toString(sumMerge(SpendNanoUSD)) AS spent
             FROM gateway_budget_scope_totals
            WHERE TenantId = {tenantId:String} GROUP BY BudgetId, ScopeId`,
          { tenantId },
        ),
      }),
      personSpend: () => spend.readEndUserSpend({ ...window, endUserId: END_USER }),
      close: () => runtime.close(),
    };
  }

  describe("when one of a person's traces is deleted forever", () => {
    /** @scenario The erasure job clears the end user from the gateway's spend and keeps the amounts */
    it("leaves the person in no row or event of that trace, and changes no figure", async () => {
      const gateway = await seeded();
      const all = ["request-1", "request-2", "request-kept"];
      expect(await gateway.rowsNaming()).toEqual(all);
      expect(await gateway.eventsNaming()).toEqual(all);
      const before = await gateway.figures();
      expect(before.byKey).toMatchObject([
        { eventCount: 3, costNanoUsd: 3 * REQUEST_COST_NANO_USD },
      ]);
      expect(before.budgetTotals).toMatchObject([{ spent: String(3 * REQUEST_COST_NANO_USD) }]);

      await gateway.erase();

      expect(await gateway.rowsNaming()).toEqual(["request-kept"]);
      expect(await gateway.eventsNaming()).toEqual(["request-kept"]);
      expect(await gateway.figures()).toEqual(before);
      expect((await gateway.personSpend()).requestCount).toBe(1);
      await gateway.close();
    }, 120_000);

    /** @scenario A request that ends after its trace was deleted keeps its cost and not its end user */
    it("stores a request that ends afterwards with its cost and without the person", async () => {
      const gateway = await seeded();
      gateway.markDeleted();
      await gateway.erase();

      await gateway.chargeLate();

      expect(await gateway.rowsNaming()).toEqual(["request-kept"]);
      expect(await gateway.eventsNaming()).toEqual(["request-kept"]);
      expect((await gateway.figures()).byKey).toMatchObject([
        { eventCount: 4, costNanoUsd: 4 * REQUEST_COST_NANO_USD },
      ]);
      await gateway.close();
    }, 120_000);

    /** @scenario Erasing the gateway's spend a second time changes nothing */
    it("changes nothing the second time, and runs no second rewrite of the table", async () => {
      const gateway = await seeded();
      const before = await gateway.figures();
      await gateway.erase();
      const mutations = () =>
        select<{ id: string }>(
          `SELECT mutation_id AS id FROM system.mutations
            WHERE database = currentDatabase() AND table = 'gateway_spend'
              AND position(command, {tenantId:String}) > 0`,
          { tenantId: gateway.tenantId },
        );
      const first = await mutations();
      expect(first).toHaveLength(1);

      await gateway.erase();

      expect(await mutations()).toEqual(first);
      expect(await gateway.rowsNaming()).toEqual(["request-kept"]);
      expect(await gateway.figures()).toEqual(before);
      await gateway.close();
    }, 120_000);

    /** @scenario Replaying the gateway's spend does not bring an erased end user back */
    it("refuses the refold and keeps the cleared row, because the request has no event left", async () => {
      const gateway = await seeded();
      await gateway.erase();
      const cleared = await gateway.figures();

      const refold = gateway.runtime.refoldAggregates({
        pipeline: GATEWAY_SPEND_PIPELINE_NAME,
        tenantId: gateway.tenantId,
        aggregateIds: ["request-1"],
        erasureId: "erasure-1",
      });

      await expect(refold).rejects.toThrow("delete");

      expect(await gateway.rowsNaming()).toEqual(["request-kept"]);
      expect(await gateway.figures()).toEqual(cleared);
      await gateway.close();
    }, 120_000);
  });
});
