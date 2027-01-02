/** @vitest-environment node */

/**
 * The Models Usage read on a real ClickHouse server: duplicate row versions count once, only
 * confirmed rows of the two request types count, and the total equals the sum billing makes
 * over the same window, for both request types.
 * @see modules/gateway/specs/langwatch-models-usage.feature
 */

import type { ClickHouseClient } from "@clickhouse/client";
import { INSTANT_EVAL_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DAY_MS,
  EXPECTED_SEEDED_GROUPS,
  FIRST_DAY_MS,
  seedModelsSpend,
} from "../../__tests__/support/langwatch-models-spend.seed.ts";
import { ClickHouseGatewayLangWatchModelsSpendRepository } from "../clickhouse.gateway-langwatch-models-spend.repository.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../clickhouse.gateway-spend-events.repository.ts";
import { startOwnGatewaySpendTable } from "./support/migrated-clickhouse.harness.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const run = nanoid(8);
const ids = {
  projectA: `models-a-${run}`,
  projectB: `models-b-${run}`,
  foreignProject: `models-foreign-${run}`,
};
const window = { fromMs: FIRST_DAY_MS, toMs: FIRST_DAY_MS + 4 * DAY_MS };

let client: ClickHouseClient;
let dropTable: (() => Promise<void>) | undefined;
let spendEvents: ClickHouseGatewaySpendEventsRepository;
let repository: ClickHouseGatewayLangWatchModelsSpendRepository;

describe.skipIf(!enabled)("the Models Usage read (real ClickHouse)", () => {
  beforeAll(async () => {
    ({ client, drop: dropTable } = await startOwnGatewaySpendTable());
    spendEvents = new ClickHouseGatewaySpendEventsRepository(async () => client);
    repository = ClickHouseGatewayLangWatchModelsSpendRepository.create(async () => client);
    // Both versions of a request stay in the table, so FINAL is what keeps them to one.
    await client.command({ query: "SYSTEM STOP MERGES gateway_spend" });
    await seedModelsSpend({
      spendEvents,
      ids,
      organizationId: `org-${run}`,
      foreignOrganizationId: `org-foreign-${run}`,
    });
  });

  afterAll(async () => {
    await dropTable?.();
  });

  /** @scenario A call is a request, not a row */
  it("counts requests, each request once at its latest version", async () => {
    const groups = await repository.findGroups({
      tenantIds: [ids.projectA, ids.projectB],
      ...window,
    });

    const rows = groups.map((g) => [
      g.day,
      g.model,
      g.requestType,
      g.projectId,
      g.calls,
      g.inputTokens,
      g.characters,
      g.costNanoUsd,
    ]);
    expect(rows).toEqual(EXPECTED_SEEDED_GROUPS(ids).map((row) => [...row]));
  });

  /** @scenario The total equals the sum billing makes over the same rows */
  it("sums the same nano-USD as billing does for every request type it counts", async () => {
    const tenantIds = [ids.projectA, ids.projectB];

    const groups = await repository.findGroups({ tenantIds, ...window });
    const total = groups.reduce((sum, group) => sum + group.costNanoUsd, 0n);
    const billed = await Promise.all(
      [INSTANT_EVAL_REQUEST_TYPE, "pii_redaction", "langwatch_models"].map((requestType) =>
        spendEvents.sumCostNanoUsdByRequestType({ tenantIds, requestType, ...window }),
      ),
    );

    expect(total).toBe(BigInt(billed[0]! + billed[1]! + billed[2]!));
  });

  /** @scenario Rows that are not charged are left out */
  it("leaves out an unconfirmed row, a decision-model row, an older row and another organization's", async () => {
    // The read is given the organization's own projects, as the service gives it.
    const groups = await repository.findGroups({
      tenantIds: [ids.projectA, ids.projectB],
      ...window,
    });

    const seeded = EXPECTED_SEEDED_GROUPS(ids);
    const expectedTotal = seeded.reduce((sum, row) => sum + row[7], 0n);
    expect(groups.reduce((sum, group) => sum + group.costNanoUsd, 0n)).toBe(expectedTotal);
    // The costs of the four rows that must add nothing, as seeded: failed, own model, before the
    // window, foreign project. None of them is a group, so none is in a total or a table.
    const leftOut = [999_999n, 888_888n, 777_777n, 666_666n];
    for (const group of groups) expect(leftOut).not.toContain(group.costNanoUsd);
    expect(groups.some((group) => group.requestType === "instant_eval_decision_model")).toBe(false);
    expect(groups.some((group) => group.projectId === ids.foreignProject)).toBe(false);
  });

  /** @scenario A member sees only the projects they may view usage of */
  it("reads only the projects it is given", async () => {
    const groups = await repository.findGroups({ tenantIds: [ids.projectB], ...window });

    expect(new Set(groups.map((group) => group.projectId))).toEqual(new Set([ids.projectB]));
  });
});
