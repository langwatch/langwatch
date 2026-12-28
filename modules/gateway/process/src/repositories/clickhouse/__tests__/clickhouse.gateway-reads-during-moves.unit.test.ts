import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
/**
 * The gateway's reads over every server while an organization switches between two of them.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { describe, expect, it } from "vitest";

import { ALL_ORGANIZATIONS } from "../../../rules/gateway-served-organizations.rules.ts";
import {
  ClickHouseGatewayOpenAdmissionsSweepRepository,
  type GatewayClickHouseInstance,
} from "../clickhouse.gateway-open-admissions-sweep.repository.ts";
import { ClickHouseGatewayPiiRedactionLedgerRepository } from "../clickhouse.gateway-pii-redaction-ledger.repository.ts";
import { ClickHouseGatewaySession } from "../clickhouse.gateway-session.store.ts";

/** Two servers that both answer every read with these rows. */
function serversWith(rows: readonly unknown[]): GatewayClickHouseInstance[] {
  const clickhouse = clickHouseQueryClientDouble({ query: async () => ({ rows: [...rows] }) });
  return ["shared", "placement_free1"].map((target) => ({
    target,
    client: ClickHouseGatewaySession.create({ clickhouse, tenantId: "" }),
    served: ALL_ORGANIZATIONS,
  }));
}

describe("given an organization that switches servers during a read of both", () => {
  /** @scenario "An open admission read on two servers is settled once" */
  it("finds an open admission of both servers once", async () => {
    const admission = (id: string, admittedAtMs: number) => ({
      tenantId: "project_1",
      gatewayRequestId: id,
      admittedAtMs,
    });
    const sweep = ClickHouseGatewayOpenAdmissionsSweepRepository.create(async () =>
      serversWith([admission("late", 2), admission("early", 1)]),
    );

    const open = await sweep.findOpenAdmissions({ now: 10, graceMs: 1, lookbackMs: 9 });

    expect(open.map(({ gatewayRequestId }) => gatewayRequestId)).toEqual(["early", "late"]);
  });

  /** @scenario "The PII ledger says that a switch fell into its read" */
  it.each([
    { name: "a switch fell into the read", marks: ["1", "4"], unreadServers: 1 },
    { name: "a move was under way", marks: [null, null], unreadServers: 1 },
    { name: "nothing moved", marks: ["1", "1"], unreadServers: 0 },
  ])("counts $unreadServers servers as not read where $name", async ({ marks, unreadServers }) => {
    const left = [...marks];
    const ledger = ClickHouseGatewayPiiRedactionLedgerRepository.create(
      async () => serversWith([]),
      async () => new Map(),
      () => left.shift() ?? null,
    );

    expect(await ledger.findDays({ fromMs: 0, toMs: 1 })).toEqual({ days: [], unreadServers });
  });
});
