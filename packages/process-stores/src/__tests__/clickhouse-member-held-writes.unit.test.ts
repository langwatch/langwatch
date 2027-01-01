/**
 * What a caller gets when its organization's writes are held for longer than it may wait.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { OrganizationMoveState } from "@langwatch/clickhouse-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";

const HELD: OrganizationMoveState = {
  organizationId: "org_acme",
  number: 2,
  phase: "held",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
};
/** The refusal the API answers a caller with, and the wait it turns into `Retry-After`. */
const TRY_AGAIN = {
  code: "clickhouse_overloaded",
  httpStatus: 503,
  retryable: true,
  meta: { retryAfterMs: 1_000 },
};

/** An API process that read `recorded` once, with servers that no write here may reach. */
async function processWith(recorded: () => Promise<readonly OrganizationMoveState[]>) {
  const member = buildClickHouse({
    config: {
      url: "http://u:p@127.0.0.1:1/langwatch",
      stagedRoutes: [
        { organizationId: "org_acme", label: "acme", url: "http://u:p@127.0.0.1:2/langwatch" },
      ],
    },
    directory: {
      organizationForTenant: async () => "org_acme",
      recordedPrivateDataplaneOf: async () => ({ clickhouseLabel: null, s3Label: null }),
    },
    role: "api",
    moveRecords: { read: recorded, report: async () => undefined },
  });
  await vi.advanceTimersByTimeAsync(1_000);
  const insert = (rows = 1) =>
    member.value.insert({
      tenantId: "project_acme",
      table: "notes",
      rows: Array.from({ length: rows }, () => ({ TenantId: "project_acme" })),
    });
  return { member, insert };
}

const refusalOf = (write: Promise<unknown>) => write.catch((error: unknown) => error);

describe("given an API process whose organization's writes wait", () => {
  let close: (() => Promise<void>) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await close?.();
  });

  /** @scenario "A write that waits too long is refused as one to try again" */
  it("answers a write that waited too long with a 503 and a time to come back", async () => {
    const { member, insert } = await processWith(async () => [HELD]);
    close = member.close;
    const refusal = refusalOf(insert());

    await vi.advanceTimersByTimeAsync(18_000);

    expect(await refusal).toMatchObject(TRY_AGAIN);
  });

  /** @scenario "Waiting writes take a limited amount of memory" */
  it("answers one write too many with the same 503 at once", async () => {
    const { member, insert } = await processWith(async () => [HELD]);
    close = member.close;
    const waiting = refusalOf(insert(20_000));
    await vi.advanceTimersByTimeAsync(0);

    const refused = await refusalOf(insert());
    await vi.advanceTimersByTimeAsync(18_000);
    await waiting;

    expect(refused).toMatchObject(TRY_AGAIN);
  });

  /** @scenario "A process that has never read the moves refuses only the staged organizations" */
  it("answers a write with the same 503 while no record of the move was ever read", async () => {
    const { member, insert } = await processWith(async () => {
      throw new Error("Postgres does not answer");
    });
    close = member.close;
    const refusal = refusalOf(insert());

    await vi.advanceTimersByTimeAsync(18_000);

    expect(await refusal).toMatchObject(TRY_AGAIN);
  });
});
