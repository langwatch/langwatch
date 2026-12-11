/**
 * @vitest-environment node
 * Real ClickHouse: a page of a project's spend events read without some keys, as the Billing
 * events list reads it for a member who may not see another member's personal key.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestClickHouseClient,
  gatewayClickHouseOver,
  testClickHouseUrl,
} from "../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../repositories/clickhouse/clickhouse.gateway-spend-events.repository.ts";
import { memorySpendStateSeed } from "./support/gateway-memory-seeds.fixture.ts";

const chUrl = testClickHouseUrl();

const suffix = nanoid(8);
const TENANT_ID = `proj-events-${suffix}`;
const HIDDEN_KEY = `vk-events-hidden-${suffix}`;
const SHARED_KEY = `vk-events-shared-${suffix}`;
const START = Temporal.Instant.from("2026-07-20T12:00:00Z").epochMilliseconds;
const WINDOW = { fromMs: START - 3_600_000, toMs: START + 3_600_000 };
/** Newer than every shared event, so an unfiltered first page holds only these. */
const HIDDEN_EVENTS = 5;
const SHARED_EVENTS = 4;
const LIMIT = 3;

let repository: ClickHouseGatewaySpendEventsRepository;
/** The repository's own client, also used to clean up, so closing it leaves no socket open. */
let client: ReturnType<typeof createTestClickHouseClient>;

/** One settled request through `virtualKeyId`, `minutesAgo` before the window's middle. */
function spendEvent({ virtualKeyId, minutesAgo }: { virtualKeyId: string; minutesAgo: number }) {
  return {
    tenantId: TENANT_ID,
    gatewayRequestId: `req-${virtualKeyId}-${minutesAgo}`,
    state: memorySpendStateSeed({
      virtualKeyId,
      occurredAtMs: START - minutesAgo * 60_000,
      updatedAt: 1,
    }),
  };
}

/** One page of the window, newest first, without `excluding`, after `cursor` if any. */
function pageOf({
  excluding,
  cursor,
}: {
  excluding: readonly string[];
  cursor?: Awaited<ReturnType<typeof repository.readSpendEventsPage>>["nextCursor"];
}) {
  return repository.readSpendEventsPage({
    tenantId: TENANT_ID,
    ...WINDOW,
    limit: LIMIT,
    excludingVirtualKeyIds: excluding,
    ...(cursor ? { cursor } : {}),
  });
}

describe.skipIf(!chUrl)("a project's spend events, read without some keys (real CH)", () => {
  beforeAll(async () => {
    client = createTestClickHouseClient(chUrl!);
    repository = ClickHouseGatewaySpendEventsRepository.create(gatewayClickHouseOver(client));
    await repository.upsertFromFold([
      ...Array.from({ length: HIDDEN_EVENTS }, (_, index) =>
        spendEvent({ virtualKeyId: HIDDEN_KEY, minutesAgo: index }),
      ),
      ...Array.from({ length: SHARED_EVENTS }, (_, index) =>
        spendEvent({ virtualKeyId: SHARED_KEY, minutesAgo: 10 + index }),
      ),
    ]);
  }, 300_000);

  afterAll(async () => {
    await client.command({
      query: "DELETE FROM gateway_spend WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: TENANT_ID },
    });
    await client.close();
  }, 120_000);

  describe("when another member's key is left out", () => {
    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("fills the first page to its limit with older events, past the newer left-out ones", async () => {
      const page = await pageOf({ excluding: [HIDDEN_KEY] });

      expect(page.rows.map((row) => row.virtualKeyId)).toEqual([
        SHARED_KEY,
        SHARED_KEY,
        SHARED_KEY,
      ]);
      expect(page.nextCursor).not.toBeNull();
    });

    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("walks on to the last shared event and never reaches a left-out one", async () => {
      const first = await pageOf({ excluding: [HIDDEN_KEY] });
      const second = await pageOf({ excluding: [HIDDEN_KEY], cursor: first.nextCursor });

      const walked = [...first.rows, ...second.rows];
      expect(walked.map((row) => row.gatewayRequestId)).toEqual(
        Array.from({ length: SHARED_EVENTS }, (_, index) => `req-${SHARED_KEY}-${10 + index}`),
      );
      expect(second.nextCursor).toBeNull();
    });
  });

  describe("when no key is left out", () => {
    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("answers the newest events, which are all the other key's", async () => {
      const page = await pageOf({ excluding: [] });

      expect(page.rows.map((row) => row.virtualKeyId)).toEqual([
        HIDDEN_KEY,
        HIDDEN_KEY,
        HIDDEN_KEY,
      ]);
    });
  });
});
