/**
 * Which server serves an organization that can move, as a process follows its record in Postgres.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import {
  ClickHouseConfigService,
  ClickHouseConnectionService,
  OrganizationMoves,
  type OrganizationMoveState,
} from "@langwatch/clickhouse-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OrganizationMoveRecords } from "../organization-move-records.ts";
import { OrganizationMoveWatch } from "../organization-move-watch.ts";

const STAGED = {
  organizationId: "org_1",
  label: "acme",
  url: "https://u:p@managed.invalid:8443/langwatch",
};

/** What Postgres records for `org_1`, and whether Postgres answers. */
function recordsOf({ recordedLabel, answers }: { recordedLabel: string | null; answers: boolean }) {
  const recorded = { recordedLabel, number: 0, answers };
  const read = vi.fn(async (): Promise<readonly OrganizationMoveState[]> => {
    if (!recorded.answers) throw new Error("Postgres does not answer");
    const state = { phase: "open", writeDatabase: null, writeRole: null } as const;
    const { number, recordedLabel: label } = recorded;
    return [{ organizationId: "org_1", number, ...state, recordedLabel: label }];
  });
  const records: OrganizationMoveRecords = { read, report: async () => undefined };
  return { recorded, records, read };
}

/** A process with a staged route for `org_1`, and the server each project is routed to. */
async function processOf({
  recordedLabel = null,
  answers = true,
}: {
  recordedLabel?: string | null;
  answers?: boolean;
} = {}) {
  const routes = new Map<string, string>();
  const moves = OrganizationMoves.create({ staged: [STAGED], routes, whileHeld: "wait" });
  const { recorded, records, read } = recordsOf({ recordedLabel, answers });
  await OrganizationMoveWatch.start({ moves, records, processId: "api-1" })?.firstLook();
  const labelOf = (organizationId: string) =>
    moves.follows({ organizationId }) ? moves.recordedLabelOf({ organizationId }) : null;
  const connection = ClickHouseConnectionService.create({
    directory: {
      organizationForTenant: async (tenantId) => (tenantId === "project_1" ? "org_1" : "org_2"),
      recordedPrivateDataplaneOf: async (organizationId) => ({
        clickhouseLabel: labelOf(organizationId),
        s3Label: null,
      }),
    },
    clientFactory: {
      create: ({ url }) => ({ host: new URL(url).hostname, close: async () => undefined }),
    },
    moving: { moves, routes, staged: [STAGED] },
  }).connect(
    ClickHouseConfigService.create().resolve({
      shared: { url: "http://shared.invalid:8123", cluster: "test" },
    }),
  );
  const servedBy = async (tenantId: string) => (await connection.resolve(tenantId)).host;
  const privateServers = () =>
    connection
      .instances()
      .filter(({ target }) => target !== "shared")
      .map(({ target, client }) => `${target} ${client.host}`);
  const nextLook = () => vi.advanceTimersByTimeAsync(1_000);
  return { recorded, read, servedBy, privateServers, nextLook };
}

describe("given a process with a staged route", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A staged organization with no recorded label is served by the shared server" */
  it("routes the organization to the shared server without a recorded label", async () => {
    const { servedBy } = await processOf();

    expect(await servedBy("project_1")).toBe("shared.invalid");
  });

  /** @scenario "A staged organization recorded under the same label is served by its staged server" */
  it("routes it to its staged server under the route's label", async () => {
    const { servedBy } = await processOf({ recordedLabel: "acme" });

    expect(await servedBy("project_1")).toBe("managed.invalid");
    expect(await servedBy("project_2")).toBe("shared.invalid");
  });

  /** @scenario "A staged organization recorded under another label is refused" */
  it("refuses it under another label, naming the variable to set", async () => {
    const { servedBy } = await processOf({ recordedLabel: "other" });

    await expect(servedBy("project_1")).rejects.toThrow("CLICKHOUSE_URL__other__org_1");
  });

  /** @scenario "Every list of private servers follows the record" */
  it("lists the staged server only while its label is recorded", async () => {
    const { recorded, privateServers, nextLook } = await processOf();
    const before = privateServers();
    Object.assign(recorded, { recordedLabel: "acme", number: 1 });
    await nextLook();
    const switched = privateServers();
    Object.assign(recorded, { recordedLabel: null, number: 2 });
    await nextLook();

    expect([before, switched, privateServers()]).toEqual([[], ["org_1 managed.invalid"], []]);
  });

  /** @scenario "A Postgres outage stops no organization that is already served" */
  it("keeps every route while Postgres does not answer", async () => {
    const { recorded, read, servedBy, nextLook } = await processOf({ recordedLabel: "acme" });
    recorded.answers = false;
    for (let second = 0; second < 60; second += 1) await nextLook();

    expect(read.mock.calls.length).toBeGreaterThan(50);
    expect(await servedBy("project_1")).toBe("managed.invalid");
    expect(await servedBy("project_2")).toBe("shared.invalid");
  });

  /** @scenario "A process that has never read the moves refuses only the staged organizations" */
  it("refuses the organization until its record was read once, and no other", async () => {
    const { recorded, servedBy, nextLook } = await processOf({ answers: false });
    const refusal = await servedBy("project_1").catch((error: unknown) => error);
    const other = await servedBy("project_2");
    recorded.answers = true;
    await nextLook();

    expect(refusal).toMatchObject({ name: "OrganizationMoveUnknownError" });
    expect(other).toBe("shared.invalid");
    expect(await servedBy("project_1")).toBe("shared.invalid");
  });
});

describe("given a process with no staged route", () => {
  /** @scenario "A process with no staged route never reads the moves" */
  it("reads no move", async () => {
    vi.useFakeTimers();
    const { records, read } = recordsOf({ recordedLabel: null, answers: true });
    const moves = OrganizationMoves.create({ staged: [], routes: new Map(), whileHeld: "wait" });
    const watch = OrganizationMoveWatch.start({ moves, records, processId: "api-1" });
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();

    expect(watch).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});
