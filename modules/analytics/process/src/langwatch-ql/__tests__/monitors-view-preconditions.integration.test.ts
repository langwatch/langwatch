/**
 * What the monitors view shows of a monitor's stored preconditions, on a real Postgres.
 * @see specs/lwql/postgres-catalog.feature
 * @vitest-environment node
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import { afterAll, describe, expect, it } from "vitest";

import { MONITOR_PRECONDITIONS_SHOWN } from "../../features/lwql-catalogue/rules/lwql-postgres-visibility-overrides.rules.ts";
import { LangWatchQLPostgresViewsService } from "../../features/provisioning/services/langwatch-ql-postgres-views.service.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("lwql-monitors-view-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const MARK = { field: "traces.error", rule: "is", value: "query_only" };
const REFUND = { field: "input", rule: "contains", value: "refund" };
const HAS_ERROR = { field: "traces.error", rule: "is", value: "true" };
const KEYED = { field: "metadata.value", rule: "is", value: "query_only", key: "plan" };

async function shown(stored: unknown): Promise<unknown> {
  if (connection === null) throw new Error("DATABASE_URL is required for the monitors view test");
  const [row] = await connection.client.$queryRawUnsafe<{ shown: unknown }[]>(
    `SELECT ${MONITOR_PRECONDITIONS_SHOWN} AS "shown" ` +
      `FROM (SELECT $1::text::jsonb AS "preconditions") AS "m"`,
    JSON.stringify(stored),
  );
  return row?.shown;
}

describe.skipIf(!databaseUrl)("given the monitors view's Preconditions column", () => {
  afterAll(() => connection?.closeOnce());

  /** @scenario "The monitors view leaves out our own query-only mark" */
  it.each([
    ["the mark alone", [MARK], []],
    ["the mark after conditions", [REFUND, HAS_ERROR, KEYED, MARK], [REFUND, HAS_ERROR, KEYED]],
    ["conditions without the mark", [REFUND, HAS_ERROR], [REFUND, HAS_ERROR]],
    ["no condition", [], []],
    ["a value that is not a list", { input: "refund" }, { input: "refund" }],
  ])("shows %s as the person set it", async (_name, stored, expected) => {
    expect(await shown(stored)).toEqual(expected);
  });

  /** @scenario "The monitors view leaves out our own query-only mark" */
  it("is what both the shared view and its scoped copy select", () => {
    const views = LWQL_VIEW_CATALOG.filter((view) => view.name === "monitors");
    const service = LangWatchQLPostgresViewsService.create();
    for (const [statement] of [
      service.approvedViewStatements({ schema: "public", views }),
      service.scopedViewStatements({ schema: "public", views }),
    ]) {
      expect(statement).toContain(`${MONITOR_PRECONDITIONS_SHOWN} AS "Preconditions"`);
    }
  });
});
