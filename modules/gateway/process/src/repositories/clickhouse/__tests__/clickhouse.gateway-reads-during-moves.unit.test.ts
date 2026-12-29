import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
/**
 * The gateway's reads over every server while an organization switches between two of them.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ALL_ORGANIZATIONS } from "../../../rules/gateway-served-organizations.rules.ts";
import {
  ClickHouseGatewayOpenAdmissionsSweepRepository,
  type GatewayClickHouseInstance,
} from "../clickhouse.gateway-open-admissions-sweep.repository.ts";
import { ClickHouseGatewayPiiRedactionLedgerRepository } from "../clickhouse.gateway-pii-redaction-ledger.repository.ts";
import { ClickHouseGatewayServers } from "../clickhouse.gateway-servers.store.ts";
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
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** @scenario "A lookup that hangs does not hold up the settlement sweep" */
  it("finds the open admissions of a server whose organizations need no lookup", async () => {
    const passed = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(passed.signal);
    const lookups: (string | undefined)[] = [];
    const clickhouse = clickHouseQueryClientDouble({
      privateRoutes: () =>
        new Map([
          ["org_own", "https://own.test/langwatch"],
          ["placement_free1", "https://placement.test/langwatch"],
        ]),
      query: async ({ organizationId }) => ({
        rows: [
          {
            organizationId: "org_1",
            tenantId: "project_1",
            gatewayRequestId: `on ${organizationId ?? "shared"}`,
            admittedAtMs: 1,
          },
        ],
      }),
      organizationsElsewhere: ({ url }) => {
        lookups.push(url);
        if (lookups.length === 2) setTimeout(() => passed.abort(new Error("no answer in time")), 0);
        return new Promise(() => undefined);
      },
    });
    const servers = ClickHouseGatewayServers.create(clickhouse);
    const sweep = ClickHouseGatewayOpenAdmissionsSweepRepository.create(async () => servers.all());

    const open = await sweep.findOpenAdmissions({ now: 10, graceMs: 1, lookbackMs: 9 });

    expect(lookups).toEqual([undefined, "https://placement.test/langwatch"]);
    expect(open.map(({ gatewayRequestId }) => gatewayRequestId)).toEqual(["on org_own"]);
  });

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

  /** @scenario "The settlement sweep reads again when a group switched during it" */
  it("finds an open admission that the first read missed, and none while moves go on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const admission = { tenantId: "project_1", gatewayRequestId: "moved", admittedAtMs: 1 };
    let reads = 0;
    const servers = async () => serversWith(reads++ === 0 ? [] : [admission]);
    const marks = ["1", "4"];
    const asked = { now: 10, graceMs: 1, lookbackMs: 9 };

    const open = await ClickHouseGatewayOpenAdmissionsSweepRepository.create(
      servers,
      () => marks.shift() ?? "4",
    ).findOpenAdmissions(asked);
    const waiting = ClickHouseGatewayOpenAdmissionsSweepRepository.create(
      servers,
      () => null,
    ).findOpenAdmissions(asked);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(open).toEqual([admission]);
    expect(reads).toBe(2);
    expect(await waiting).toEqual([]);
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
