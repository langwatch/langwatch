/** @vitest-environment node */

/**
 * A priced PII redaction model call, written through gateway's subscriber service and the internal
 * protocol and folded into the spend record: the row billing's meter sums (ADR-201).
 * @see modules/data-privacy/specs/pii-redaction-billing.feature
 */

import type { ClickHouseClient } from "@clickhouse/client";
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { createTenantId } from "@langwatch/eventing";
import type { ProjectWithTeam } from "@langwatch/project-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { confirmSpendCommandDataSchema } from "../../../eventing/gateway-spend-commands.process.ts";
import { ConfirmSpendCommand } from "../../../eventing/gateway-spend.intent.ts";
import { GatewaySpendStore } from "../../../eventing/gateway-spend.pipeline.ts";
import { GatewaySpendFoldProjection } from "../../../eventing/gateway-spend.projection.ts";
import { GatewayPiiRedactionSpendService } from "../../../features/spend/services/gateway-pii-redaction-spend.service.ts";
import { GatewaySpendEventsService } from "../../../features/spend/services/gateway-spend-events.service.ts";
import { ALL_ORGANIZATIONS } from "../../../rules/gateway-served-organizations.rules.ts";
import {
  GatewayInternalProtocolService,
  type GatewayInternalProtocolMembers,
} from "../../../services/gateway-internal-protocol.service.ts";
import { ClickHouseGatewayPiiRedactionLedgerRepository } from "../clickhouse.gateway-pii-redaction-ledger.repository.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../clickhouse.gateway-spend-events.repository.ts";
import { gatewayClickHouseOver } from "./support/clickhouse-endpoint.support.ts";
import { startMigratedGatewayClickHouse } from "./support/migrated-clickhouse.harness.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const run = nanoid(8);
const PROJECT = `pii-redaction-ledger-${run}`;
const ORGANIZATION = `org-pii-${run}`;
const OCCURRED_AT = Date.UTC(2026, 10, 11, 10, 0, 0);

let client: ClickHouseClient;
let store: GatewaySpendStore;
let protocol: GatewayInternalProtocolService;
let ledger: ClickHouseGatewaySpendEventsRepository;

/** The ledger's own confirm path: the command's event, folded and stored as the pipeline does. */
async function confirmThroughTheSpine(payload: unknown): Promise<void> {
  const data = confirmSpendCommandDataSchema.parse(payload);
  const [event] = await new ConfirmSpendCommand().handle({
    tenantId: createTenantId(data.tenantId),
    data,
  } as Parameters<ConfirmSpendCommand["handle"]>[0]);
  if (!event) throw new Error("the confirm command produced no event");

  const projection = GatewaySpendFoldProjection.create({ store });
  const context = { aggregateId: event.aggregateId, tenantId: event.tenantId };
  const read = await store.get(event.aggregateId, context);
  const state = projection.apply(read.kind === "folded" ? read.state : projection.init(), event);
  await store.store(state, context);
}

/** Only what this suite named; anything else refuses by name. */
function suppliedMembers(
  members: Partial<GatewayInternalProtocolMembers>,
): GatewayInternalProtocolMembers {
  return new Proxy(members as GatewayInternalProtocolMembers, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);

      throw new Error(
        `recordPricedSpend reached "${String(property)}", which this suite did not supply`,
      );
    },
  });
}

function fact({
  requestId,
  priceNanoUsd,
  occurredAt = OCCURRED_AT,
  characters = priceNanoUsd / 500,
}: {
  requestId: string;
  priceNanoUsd: number;
  occurredAt?: number;
  characters?: number;
}): PiiRedactionSpendPricedEventData {
  return {
    tenantId: ORGANIZATION,
    occurredAt,
    organizationId: ORGANIZATION,
    projectId: PROJECT,
    requestId,
    model: "pii-redaction-model",
    rateVersion: "pii_redaction@500nano_per_char",
    characters,
    texts: 3,
    priceNanoUsd,
    costNanoUsd: 93_534,
  };
}

describe.skipIf(!enabled)(
  "the spend record of a PII redaction model call (real ClickHouse)",
  () => {
    beforeAll(async () => {
      ({ client } = await startMigratedGatewayClickHouse());
      ledger = new ClickHouseGatewaySpendEventsRepository(gatewayClickHouseOver(client));
      store = GatewaySpendStore.create(ledger);
      protocol = GatewayInternalProtocolService.create(
        suppliedMembers({
          spend: {
            commands: { confirmSpend: { send: confirmThroughTheSpine } },
            rating: {
              rate: () => {
                throw new Error("a self-priced outcome must not be re-rated");
              },
            },
          },
        }),
      );
    }, 120_000);

    afterAll(async () => {
      if (!client) return;
      await client.command({
        query: "ALTER TABLE gateway_spend DELETE WHERE TenantId = {tenantId:String}",
        query_params: { tenantId: PROJECT },
      });
    }, 120_000);

    /** @scenario "The ledger row carries the price as its cost and names the PII redaction model" */
    /** @scenario "The same span redacted twice is one request" */
    it("holds one row per call, however often its fact arrives, and billing's sum reads them", async () => {
      const spend = GatewayPiiRedactionSpendService.create({
        projects: {
          findWithTeam: async (projectId) =>
            projectId === PROJECT
              ? ({
                  id: projectId,
                  team: { id: `team-${run}`, organizationId: ORGANIZATION },
                } as ProjectWithTeam)
              : null,
        },
        recordPricedSpend: (input) => protocol.recordPricedSpend(input),
      });
      const first = fact({ requestId: `piiredaction_a${run}`, priceNanoUsd: 600_000_000 });
      const second = fact({ requestId: `piiredaction_b${run}`, priceNanoUsd: 523_400_000 });

      // The first call's fact is delivered twice, as a retried ingestion would.
      await spend.recordPiiRedactionSpend({ fact: first });
      await spend.recordPiiRedactionSpend({ fact: first });
      await spend.recordPiiRedactionSpend({ fact: second });

      const result = await client.query({
        query: `
        SELECT GatewayRequestId, Status, RequestType, Model, OrganizationId, VirtualKeyId,
               TokensInput, CostNanoUSD, Metadata
        FROM gateway_spend FINAL
        WHERE TenantId = {tenantId:String}
        ORDER BY GatewayRequestId`,
        query_params: { tenantId: PROJECT },
        format: "JSONEachRow",
      });
      const rows = await result.json<{
        GatewayRequestId: string;
        Status: string;
        RequestType: string;
        Model: string;
        OrganizationId: string;
        VirtualKeyId: string;
        TokensInput: number | string;
        CostNanoUSD: number | string;
        Metadata: string;
      }>();
      expect(rows.map((row) => row.GatewayRequestId)).toEqual([first.requestId, second.requestId]);
      expect(rows[0]).toMatchObject({
        Status: "confirmed",
        RequestType: "pii_redaction",
        Model: "pii-redaction-model",
        OrganizationId: ORGANIZATION,
        VirtualKeyId: "",
      });
      expect(Number(rows[0]?.TokensInput)).toBe(0);
      expect(Number(rows[0]?.CostNanoUSD)).toBe(600_000_000);
      expect(JSON.parse(rows[0]?.Metadata ?? "{}")).toEqual({
        pii_redaction: { cost_usd: 0.000093534, characters: 1_200_000, texts: 3 },
      });

      const total = await GatewaySpendEventsService.create(ledger).sumSpendNanoUsdByRequestType({
        tenantIds: [PROJECT],
        requestType: "pii_redaction",
        fromMs: Date.UTC(2026, 10, 1),
        toMs: Date.UTC(2026, 11, 1),
      });
      expect(total).toBe(1_123_400_000);
    });

    /** @scenario "pii.usage_by_org reads the model's ledger per organization and day" */
    it("sums one organization's confirmed rows per UTC day, free characters apart, on every server", async () => {
      const spend = GatewayPiiRedactionSpendService.create({
        projects: {
          findWithTeam: async (projectId) =>
            projectId === PROJECT
              ? ({
                  id: projectId,
                  team: { id: `team-${run}`, organizationId: ORGANIZATION },
                } as ProjectWithTeam)
              : null,
        },
        recordPricedSpend: (input) => protocol.recordPricedSpend(input),
      });
      const day = Date.UTC(2026, 10, 20);
      await spend.recordPiiRedactionSpend({
        fact: fact({
          requestId: `piiredaction_c${run}`,
          priceNanoUsd: 5_000_000,
          occurredAt: day + 1,
        }),
      });
      await spend.recordPiiRedactionSpend({
        fact: fact({
          requestId: `piiredaction_d${run}`,
          priceNanoUsd: 0,
          characters: 2_000,
          occurredAt: day + 2,
        }),
      });
      const shared = await gatewayClickHouseOver(client)("");
      const signals: unknown[] = [];
      const unreachable: typeof shared = {
        ...shared,
        query: async (query) => {
          signals.push(query.signal);
          throw new Error("private server unreachable");
        },
      };
      const repository = ClickHouseGatewayPiiRedactionLedgerRepository.create(async () => [
        { target: "shared", client: shared, served: ALL_ORGANIZATIONS },
        { target: "private", client: unreachable, served: ALL_ORGANIZATIONS },
      ]);

      const read = await repository.findDays({ fromMs: day, toMs: day + 24 * 60 * 60 * 1000 });

      expect(read.unreadServers).toBe(1);
      expect(signals).toEqual([expect.any(AbortSignal)]);
      expect(read.days.filter((row) => row.organizationId === ORGANIZATION)).toEqual([
        {
          day,
          organizationId: ORGANIZATION,
          batches: 2,
          texts: 6,
          characters: 12_000,
          freeCharacters: 2_000,
          priceNanoUsd: 5_000_000,
          costNanoUsd: 2 * 93_534,
        },
      ]);
    });

    /** @scenario "pii.usage_by_org reads the model's ledger per organization and day" */
    it("counts each request by its newest version only, and nothing outside the model's requests", async () => {
      const organizationId = `org-pii-versions-${run}`;
      const day = Date.UTC(2026, 10, 22);
      const row = (fields: {
        requestId: string;
        status: string;
        version: number;
        requestType?: string;
        occurredAt?: number;
        characters?: number;
      }) => ({
        TenantId: PROJECT,
        GatewayRequestId: fields.requestId,
        OrganizationId: organizationId,
        VirtualKeyId: "",
        Model: "pii-redaction-model",
        RequestType: fields.requestType ?? "pii_redaction",
        Status: fields.status,
        CostNanoUSD: 50_000,
        Metadata: JSON.stringify({
          pii_redaction: { cost_usd: 0.000001, characters: fields.characters ?? 100, texts: 1 },
        }),
        OccurredAt: new Date(fields.occurredAt ?? day + 1000)
          .toISOString()
          .replace("T", " ")
          .replace("Z", ""),
        EventTimestamp: fields.version,
      });
      const rows = [
        // Admitted, then confirmed: counted once.
        row({ requestId: `versions_a${run}`, status: "admitted", version: 1 }),
        row({ requestId: `versions_a${run}`, status: "confirmed", version: 2 }),
        // Confirmed, then superseded by a failure: not counted.
        row({ requestId: `versions_b${run}`, status: "confirmed", version: 1, characters: 7_000 }),
        row({ requestId: `versions_b${run}`, status: "failed", version: 2 }),
        // Another request type and another day: never read.
        row({
          requestId: `versions_c${run}`,
          status: "confirmed",
          version: 1,
          requestType: "chat",
        }),
        row({
          requestId: `versions_d${run}`,
          status: "confirmed",
          version: 1,
          occurredAt: day + 24 * 60 * 60 * 1000 + 1000,
        }),
      ];
      // Separate synchronous inserts with merges stopped: findDays reads the versions uncollapsed.
      await client.command({ query: "SYSTEM STOP MERGES gateway_spend" });
      onTestFinished(() =>
        client.command({ query: "SYSTEM START MERGES gateway_spend" }).then(() => {}),
      );
      for (const values of rows) {
        await client.insert({
          table: "gateway_spend",
          format: "JSONEachRow",
          values: [values],
          clickhouse_settings: { async_insert: 0, optimize_on_insert: 0 },
        });
      }
      const stored = await client.query({
        query: `SELECT GatewayRequestId, count() AS versions FROM gateway_spend
          WHERE TenantId = {tenantId:String} AND GatewayRequestId IN ({ids:Array(String)})
          GROUP BY GatewayRequestId ORDER BY GatewayRequestId`,
        query_params: { tenantId: PROJECT, ids: [`versions_a${run}`, `versions_b${run}`] },
        format: "JSONEachRow",
      });
      expect(await stored.json()).toEqual([
        { GatewayRequestId: `versions_a${run}`, versions: 2 },
        { GatewayRequestId: `versions_b${run}`, versions: 2 },
      ]);
      const shared = await gatewayClickHouseOver(client)("");
      const repository = ClickHouseGatewayPiiRedactionLedgerRepository.create(async () => [
        { target: "shared", client: shared, served: ALL_ORGANIZATIONS },
      ]);

      const read = await repository.findDays({ fromMs: day, toMs: day + 24 * 60 * 60 * 1000 });

      expect(read.unreadServers).toBe(0);
      expect(read.days.filter((entry) => entry.organizationId === organizationId)).toEqual([
        {
          day,
          organizationId,
          batches: 1,
          texts: 1,
          characters: 100,
          freeCharacters: 0,
          priceNanoUsd: 50_000,
          costNanoUsd: 1_000,
        },
      ]);
    });
  },
);
