/**
 * Main's per-organization ClickHouse family, `CLICKHOUSE_URL__<label>__<orgId>=<url>`, parsed once
 * at boot from the stores' secret family (ARCHITECTURE.md §7). Each URL carries credentials: a
 * refusal names the variable, never its value.
 */
import {
  parseRetiredRoutingTable,
  parseRoutingTable,
  parseServerKinds,
  PRIVATE_ROUTE_ENV_PREFIX,
  privateRouteNameOf,
  RETIRED_ROUTE_ENV_PREFIX,
} from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";

import type {
  ClickHousePrivateRoute,
  ClickHouseRetiredRoute,
  MalformedPrivateVariable,
} from "./config.ts";

const logger = createLogger("langwatch:stores:clickhouse-routes");

/** `CLICKHOUSE_READER_URL__<label>__<orgId>`: each private server as the app reader (ADR-272). */
export const READER_ROUTE_ENV_PREFIX = "CLICKHOUSE_READER_URL__";

/** `CLICKHOUSE_WRITER_URL__<label>__<orgId>`: each private server as the insert-only writer. */
export const WRITER_ROUTE_ENV_PREFIX = "CLICKHOUSE_WRITER_URL__";

/**
 * Each organization's own server, the variables present but unusable, and the retired routes,
 * from the family; `prefix` names the identity's family (system, reader or writer). A route whose
 * server kind cannot be read is unusable too: its statements would be sent on a guess.
 */
export function clickhouseRouteFamilyOf(
  family: ReadonlyMap<string, string>,
  retiredFamily: ReadonlyMap<string, string> = new Map(),
  {
    prefix = PRIVATE_ROUTE_ENV_PREFIX,
    serverKinds = new Map(),
  }: { prefix?: string; serverKinds?: ReadonlyMap<string, string> } = {},
): {
  routes: readonly ClickHousePrivateRoute[];
  malformed: readonly MalformedPrivateVariable[];
  retired: readonly ClickHouseRetiredRoute[];
} {
  const table = parseRoutingTable(Object.fromEntries(family), { prefix });

  for (const { envVar, reason } of table.skipped) {
    logger.warn({ envVar, reason }, "ClickHouse private route skipped");
  }
  for (const { envVar, organizationId } of table.ambiguous) {
    logger.warn({ envVar, organizationId }, "ClickHouse private route name is ambiguous");
  }

  const { kinds, refused } = parseServerKinds(Object.fromEntries(serverKinds));
  const labelOf = (variable: string) => privateRouteNameOf({ prefix, variable }).label;
  const unreadable = [...refused].filter(([organizationId]) => table.routes.has(organizationId));
  for (const [organizationId, variables] of unreadable) {
    logger.error(
      { organizationId, variables },
      'ClickHouse server kind must be one variable set to exactly "managed" or "self-run": the organisation\'s route is refused',
    );
  }
  const served = [...table.routes].filter(([organizationId]) => !refused.has(organizationId));
  const routes = served.map(([organizationId, url]) => {
    const variable = table.variables?.get(organizationId);
    const managed = kinds.get(organizationId) === "managed" ? { isManaged: true } : {};
    return variable === undefined
      ? { organizationId, url, ...managed }
      : { organizationId, url, variable, label: labelOf(variable), ...managed };
  });
  const malformed = [
    ...[...(table.malformed ?? [])].map(([organizationId, variable]) => ({
      organizationId,
      variable,
      label: labelOf(variable),
    })),
    ...unreadable.map(([organizationId, variables]) => ({
      organizationId,
      variable: variables.join(" and "),
      label: labelOf(table.variables?.get(organizationId) ?? ""),
    })),
  ];
  return { routes, malformed, retired: retiredRoutesOf(retiredFamily) };
}

/**
 * The organizations moved back to shared, each with the label of the server it left. Only the
 * name counts here: a retired URL that does not parse still names its label.
 */
function retiredRoutesOf(family: ReadonlyMap<string, string>): readonly ClickHouseRetiredRoute[] {
  const table = parseRetiredRoutingTable(Object.fromEntries(family));
  const variables = [...(table.variables ?? new Map()), ...(table.malformed ?? new Map())];
  return variables.map(([organizationId, variable]: [string, string]) => ({
    organizationId,
    label: privateRouteNameOf({ prefix: RETIRED_ROUTE_ENV_PREFIX, variable }).label,
  }));
}

/** Each organization's own server, from the resolved family; an unusable entry is skipped. */
export function clickhouseRoutesOf(
  family: ReadonlyMap<string, string>,
): readonly ClickHousePrivateRoute[] {
  return clickhouseRouteFamilyOf(family).routes;
}

/** The server and database a URL names, read as the driver reads them; no credentials or query. */
function serverOf(url: string): string | undefined {
  try {
    const parsed = new URL(url.trim());
    const database = parsed.pathname.trim().length > 1 ? parsed.pathname.slice(1) : "default";
    return `${parsed.origin}/${database}`;
  } catch {
    return undefined;
  }
}

/**
 * The private routes that name the shared server itself. Each gets a statement bound of its own
 * over the one socket pool, so the shared server takes more statements than its bound says.
 */
export function privateRoutesOnTheSharedServer({
  sharedUrl,
  routes,
}: {
  sharedUrl: string | undefined;
  routes: readonly ClickHousePrivateRoute[];
}): readonly ClickHousePrivateRoute[] {
  const shared = sharedUrl === undefined ? undefined : serverOf(sharedUrl);
  if (shared === undefined) return [];
  return routes.filter((route) => serverOf(route.url) === shared);
}
