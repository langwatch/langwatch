/**
 * The staged ClickHouse servers that serve their organization: after a live switch the label in
 * Postgres names them, and the variable is renamed later.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import {
  parseRoutingTable,
  parseStagedRoutingTable,
  PRIVATE_ROUTE_ENV_PREFIX,
  privateRouteVariableOf,
  STAGED_ROUTE_ENV_PREFIX,
} from "@langwatch/clickhouse-client";
import pg from "pg";

import type { UpgradePostgres } from "../ports.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/** A first install has no organization yet, and an older schema no label: nothing was switched. */
const NOTHING_RECORDED = new Set(["42P01", "42703"]);

/**
 * The environment with each staged route in use named as a live one, so the upgrade migrates that
 * server, and fails on it, as on every other server that serves an organization.
 */
export async function withServedStagedRoutes({
  environment,
  postgres,
}: {
  environment: Environment;
  postgres: UpgradePostgres;
}): Promise<Environment> {
  const variables = Object.keys(environment);
  if (!variables.some((name) => name.startsWith(STAGED_ROUTE_ENV_PREFIX))) return environment;
  const { routes: live } = parseRoutingTable({ ...environment });
  const { routes: all } = parseStagedRoutingTable({ ...environment });
  const staged = [...all].filter(([organizationId]) => !live.has(organizationId));
  if (staged.length === 0) return environment;
  const labels = await recordedLabels({ postgres, organizationIds: staged.map(([id]) => id) });
  const served = { ...environment };
  for (const [organizationId, url] of staged) {
    const name = { label: labels.get(organizationId) ?? "", organizationId };
    const variable = privateRouteVariableOf({ prefix: STAGED_ROUTE_ENV_PREFIX, ...name });
    if (!labels.has(organizationId) || environment[variable] === undefined) continue;
    delete served[variable];
    served[privateRouteVariableOf({ prefix: PRIVATE_ROUTE_ENV_PREFIX, ...name })] = url;
  }
  return served;
}

async function recordedLabels({
  postgres,
  organizationIds,
}: {
  postgres: UpgradePostgres;
  organizationIds: readonly string[];
}): Promise<ReadonlyMap<string, string>> {
  try {
    const { rows } = await postgres.query<{ id: string; label: string }>(
      `SELECT "id", "privateClickHouseLabel" AS "label" FROM "Organization"
        WHERE "id" = ANY($1) AND "privateClickHouseLabel" IS NOT NULL`,
      [organizationIds],
    );
    return new Map(rows.map(({ id, label }) => [id, label]));
  } catch (error) {
    if (error instanceof pg.DatabaseError && NOTHING_RECORDED.has(error.code ?? "")) {
      return new Map();
    }
    throw error;
  }
}
