/** @see specs/private-dataplane/clickhouse-live-switch.feature */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { describe, expect, it, vi } from "vitest";

import { clickhouseMoveOrganization } from "../clickhouse-move-organization.ts";

/** Nothing answers there: a task that reads Postgres fails by another name. */
const { client } = PrismaConnectionService.create({
  guard: PrismaTenancyGuardService.create(),
  logger: createLogger("langwatch:tasks:test:move-organization"),
}).connect(
  PrismaConfigService.create().resolve({ databaseUrl: "postgresql://127.0.0.1:1/none", log: [] }),
);

/** The move task while another run holds the upgrade lease, with no server configured. */
function besideAnUpgrade() {
  const hold = vi.fn(() => Promise.reject(new Error("Another run holds the upgrade lease")));
  const database = { client, sql: { query: vi.fn() }, hold };
  const move = (...flags: string[]) =>
    clickhouseMoveOrganization({
      input: { environment: {}, connections: { database } },
      args: ["--org", "org_1", "--label", "acme", ...flags],
    });
  return { hold, move };
}

describe("given an upgrade that runs", () => {
  /** @scenario "A move and an upgrade never run at the same time" */
  it.each(["--dry-run=false", "--undo"])("does nothing with %s", async (flag) => {
    const { move } = besideAnUpgrade();

    await expect(move(flag)).rejects.toThrow("Another run holds the upgrade lease");
  });

  /** @scenario "A move and an upgrade never run at the same time" */
  it("plans without the lease", async () => {
    const { hold, move } = besideAnUpgrade();

    await expect(move()).rejects.toThrow(/CLICKHOUSE_/);
    expect(hold).not.toHaveBeenCalled();
  });
});
