/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * A GDPR erasure of webhook deliveries (ADR-217) over the migrated event log and the Postgres
 * process tables and delivery log, behind the tenancy guard the product runs.
 */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { EventSourcing, PipelineEventStore } from "@langwatch/eventing";
import {
  createEventingRetentionConfiguration,
  type EventingClickHouseClient,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
  PrismaProcessStore,
} from "@langwatch/eventing/server";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { createTestLogger } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import {
  WEBHOOK_DELIVERY_PIPELINE_NAME,
  WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE,
} from "@langwatch/webhook-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PrismaWebhookEndpointRepository } from "../../repositories/prisma/prisma.webhook-endpoint.repository.ts";
import { PrismaWebhookRetentionRepository } from "../../repositories/prisma/prisma.webhook-retention.repository.ts";
import { WEBHOOK_DELIVERY_PROCESS_NAME } from "../../rules/webhook-delivery-contract.rules.ts";
import { PERSON, WebhookDeliveryErasureHarness } from "./support/webhook-erasure.harness.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const hasClickHouse = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const HOUR_MS = 60 * 60 * 1000;

async function migratedClickHouse(): Promise<ClickHouseClient> {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "webhook-migrated",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the webhook suite");
  await migrateTestClickHouseOnce({
    url: endpoint.url,
    migrate: async () => {
      // A cluster name would switch every engine to its Replicated form, which needs a Keeper.
      vi.stubEnv("CLICKHOUSE_CLUSTER", undefined);
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: endpoint.url, privateEndpoints: [] },
        }).execute();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  });
  return createClient({
    url: endpoint.url,
    request_timeout: 180_000,
    clickhouse_settings: {
      ...DEFAULT_CLICKHOUSE_SETTINGS,
      date_time_input_format: "best_effort",
    },
  });
}

describe.skipIf(!connection || !hasClickHouse)(
  "erasing the end user from webhook deliveries (real ClickHouse and Postgres)",
  () => {
    const ns = randomUUID().slice(0, 8);
    const organizationId = `org-webhook-erasure-${ns}`;
    const teamId = `team-webhook-erasure-${ns}`;
    const projectId = `project-webhook-erasure-${ns}`;
    const otherProjectId = `project-webhook-erasure-other-${ns}`;
    const REQUESTS = [
      { projectId, requestId: `erased-${ns}`, traceId: `trace-erased-${ns}` },
      { projectId, requestId: `kept-${ns}`, traceId: `trace-kept-${ns}` },
      { projectId: otherProjectId, requestId: `elsewhere-${ns}`, traceId: `trace-erased-${ns}` },
    ];
    let clickhouse: ClickHouseClient;

    function database() {
      if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required");
      return connection.client;
    }

    beforeAll(async () => {
      clickhouse = await migratedClickHouse();
      await database().organization.create({
        data: { id: organizationId, name: "Webhook erasure", slug: organizationId },
      });
      await database().team.create({
        data: { id: teamId, name: "Webhook erasure", slug: teamId, organizationId },
      });
      for (const id of [projectId, otherProjectId]) {
        await database().project.create({
          data: { id, name: id, slug: id, teamId, language: "", framework: "", apiKey: id },
        });
      }
    }, 600_000);

    afterAll(async () => {
      await clickhouse?.close();
      if (!connection) return;
      const ofProcess = {
        processName: WEBHOOK_DELIVERY_PROCESS_NAME,
        projectId: { in: [organizationId, projectId, otherProjectId] },
      };
      await cleanupTestRows(connection.client, [
        ["processManagerOutbox", ofProcess],
        ["processManagerInbox", ofProcess],
        ["processManagerInstance", ofProcess],
        ["webhookEndpointDelivery", { organizationId }],
        ["webhookEndpointDelivery", { projectId }],
        ["webhookEndpoint", { organizationId }],
        ["project", { teamId }],
      ]);
      await connection.client.team.delete({ where: { id: teamId } });
      await connection.client.organization.delete({ where: { id: organizationId } });
      await connection.closeOnce();
    });

    async function delivered() {
      const prisma = database();
      const client: EventingClickHouseClient = {
        query: ({ query, query_params, format }) =>
          clickhouse.query({ query, query_params, format }),
        insert: ({ table, values, format }) =>
          clickhouse.insert({ table, values: [...values], format }),
      };
      const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });
      const log = EventingClickHouseEventStore.create({
        repository: EventingClickHouseEventRepository.create({
          resolveClient: async () => client,
          retention,
          erasureClient: vendorQueryClient({ vendor: clickhouse, indexes: [] }),
        }),
        retention,
      });
      const runtime = new EventSourcing({ eventStore: log });
      const eventStore = PipelineEventStore.create({
        pipeline: WEBHOOK_DELIVERY_PIPELINE_NAME,
        log: () => log,
        refold: () => (input) => runtime.refoldAggregates(input),
      });
      eventStore.bindTo({ aggregate: { type: WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE } });

      const harness = await WebhookDeliveryErasureHarness.create({
        organizationId,
        requests: REQUESTS,
        processStore: PrismaProcessStore.create({ database: prisma }),
        runtime,
        eventStore,
        repositories: {
          endpoints: PrismaWebhookEndpointRepository.create({
            prisma,
            ids: { newEndpointId: () => `whep_${randomUUID()}` },
            secrets: { encrypt: (value) => value, decrypt: (value) => value },
          }),
          retention: PrismaWebhookRetentionRepository.create({ prisma }),
        },
      });
      return {
        harness,
        erase: () =>
          harness.erasure.eraseTraces({
            organizationId,
            projectId,
            traceIds: [`trace-erased-${ns}`],
            tracesFromMs: Date.now() - HOUR_MS,
          }),
        eventsNamingPerson: async () => {
          const result = await clickhouse.query({
            query: `SELECT DISTINCT AggregateId AS id FROM event_log
                     WHERE TenantId IN {tenantIds:Array(String)}
                       AND position(EventPayload, {text:String}) > 0
                     ORDER BY id`,
            query_params: { tenantIds: [projectId, otherProjectId], text: PERSON },
            format: "JSONEachRow",
          });
          return (await result.json<{ id: string }>()).map((row) => row.id);
        },
        /** The delivery log, with the answers the refusing receiver gave: the body it was sent. */
        attempts: () =>
          prisma.webhookEndpointDelivery.findMany({
            where: { organizationId },
            orderBy: [{ firedAt: "asc" }, { id: "asc" }],
          }),
        close: () => runtime.close(),
      };
    }

    describe("when one of a person's traces is deleted forever", () => {
      /** @scenario The erasure job clears the end user from webhook deliveries */
      /** @scenario A webhook delivery not sent yet goes out without the end user of its erased trace */
      it("leaves the person in no copy of that trace, keeps the others and still delivers", async () => {
        const webhooks = await delivered();
        const { harness } = webhooks;
        const isErased = (copy: string) => copy.includes(`erased-${ns}`);
        const copies = await harness.processCopiesNamingPerson();
        expect(copies.filter(isErased)).toEqual(
          ["accepting batch", "buffering buffer", "deliver", "refusing batch", "state"].map(
            (place) => `${place} ${projectId}/erased-${ns}`,
          ),
        );
        expect(await webhooks.eventsNamingPerson()).toEqual(
          REQUESTS.map(({ requestId }) => requestId).toSorted(),
        );
        const answersBefore = await webhooks.attempts();
        const withoutAnswer = (row: (typeof answersBefore)[number]) => ({
          ...row,
          error: null,
          response: null,
        });
        const naming = (rows: typeof answersBefore, requestId: string) =>
          rows.filter((row) => JSON.stringify(row.response)?.includes(requestId));
        expect(naming(answersBefore, `erased-${ns}`)).not.toEqual([]);

        await webhooks.erase();

        const othersLeft = copies.filter((copy) => !isErased(copy));
        expect(await harness.processCopiesNamingPerson()).toEqual(othersLeft);
        expect(await webhooks.eventsNamingPerson()).toEqual(
          [`elsewhere-${ns}`, `kept-${ns}`].toSorted(),
        );
        const answersAfter = await webhooks.attempts();
        expect(naming(answersAfter, `erased-${ns}`)).toEqual([]);
        expect(answersAfter.map(withoutAnswer)).toEqual(answersBefore.map(withoutAnswer));
        expect(naming(answersAfter, `kept-${ns}`)).toEqual(naming(answersBefore, `kept-${ns}`));

        await webhooks.erase();

        expect(await harness.processCopiesNamingPerson()).toEqual(othersLeft);
        expect(await webhooks.attempts()).toEqual(answersAfter);

        harness.refuses = false;
        await harness.dispatch({ laterMs: 61_000 });
        await harness.flushBuffer();
        const [refused, retried] = harness.receivedBy("refusing", `erased-${ns}`);
        expect(refused).toMatchObject({ end_user_id: PERSON });
        expect(retried).toEqual({ ...refused, end_user_id: null, labels: [], metadata: {} });
        expect(harness.receivedBy("buffering", `erased-${ns}`)).toEqual([retried]);
        await webhooks.close();
      }, 120_000);
    });
  },
);
