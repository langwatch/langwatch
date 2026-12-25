// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { ClickHouseClient } from "@clickhouse/client";
import { clickHouseClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { GovernanceKpiContribution } from "../../governance.repositories.ts";
import { ClickHouseAnomalySpendRepository } from "../clickhouse.anomaly-spend.repository.ts";

const at = Temporal.Instant.fromEpochMilliseconds(1_700_000_000_000);
const row: GovernanceKpiContribution = {
  tenantId: "project-1",
  sourceId: "source-1",
  sourceType: "otel_generic",
  hourBucket: at,
  traceId: "trace-1",
  spendUsd: 0.01,
  promptTokens: 10,
  completionTokens: 1,
  lastEventOccurredAt: at,
};

function setup() {
  const insert = vi.fn(async (_request: Parameters<ClickHouseClient["insert"]>[0]) => {});
  const client = clickHouseClientDouble({ insert });
  return { insert, repository: ClickHouseAnomalySpendRepository.create(async () => client) };
}

describe("when governance spend rows are written", () => {
  /** @scenario "Every single-row projection write waits for its flush" */
  it("checks one insert carries the rows and waits for the flush", async () => {
    const { insert, repository } = setup();

    await repository.insertContributions([row, { ...row, traceId: "trace-2" }]);

    expect(insert).toHaveBeenCalledOnce();
    const request = insert.mock.calls[0]?.[0];
    expect(request?.values).toHaveLength(2);
    expect(request?.clickhouse_settings).toEqual({ async_insert: 1, wait_for_async_insert: 1 });
  });

  it("checks no rows is no insert, and rows of two tenants are refused", async () => {
    const { insert, repository } = setup();

    await repository.insertContributions([]);
    const mixed = repository.insertContributions([row, { ...row, tenantId: "project-2" }]);

    await expect(mixed).rejects.toThrow("one tenant per write");
    expect(insert).not.toHaveBeenCalled();
  });
});
