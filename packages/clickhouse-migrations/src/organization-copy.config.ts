/**
 * Where an organization copy reads and writes, from the task's environment: the shared server
 * (`CLICKHOUSE_URL`) and the organization's staged or live route. Errors name variables, never
 * their values. Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import {
  parseRoutingTable,
  parseStagedRoutingTable,
  PRIVATE_ROUTE_ENV_PREFIX,
  privateRouteNameOf,
  STAGED_ROUTE_ENV_PREFIX,
} from "@langwatch/clickhouse-client";

import type { CopySourceAccess } from "./organization-copy.report.ts";

/** `host:port` the target server dials for the shared server's native protocol. */
export const COPY_SOURCE_ADDRESS_VARIABLE = "CLICKHOUSE_COPY_SOURCE_ADDRESS";

export interface OrganizationCopyEndpoints {
  /** The shared server's HTTP URL, with its database, for counts and the catalogue. */
  readonly sourceUrl: string;
  readonly sourceDatabase: string;
  readonly targetUrl: string;
  readonly targetDatabase: string;
  /** The variable the target came from, by name. */
  readonly targetVariable: string;
  readonly targetStaged: boolean;
  readonly access: CopySourceAccess;
}

export class OrganizationCopyConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrganizationCopyConfigurationError";
  }
}

function databaseOf({ url, variable }: { url: URL; variable: string }): string {
  const database = url.pathname.replace(/^\//, "");
  if (database === "")
    throw new OrganizationCopyConfigurationError(`${variable} names no database`);
  return database;
}

function parsed({ value, variable }: { value: string; variable: string }): URL {
  try {
    return new URL(value.trim());
  } catch {
    throw new OrganizationCopyConfigurationError(`${variable} is not a URL`);
  }
}

/** The organization's route under `label`, staged first; both at once is refused. */
function targetOf({
  source,
  organizationId,
  label,
}: {
  source: Record<string, string | undefined>;
  organizationId: string;
  label: string;
}): { url: string; variable: string; staged: boolean } {
  const families = [
    { table: parseStagedRoutingTable(source), prefix: STAGED_ROUTE_ENV_PREFIX, staged: true },
    { table: parseRoutingTable(source), prefix: PRIVATE_ROUTE_ENV_PREFIX, staged: false },
  ];
  const found = families.flatMap(({ table, prefix, staged }) => {
    const variable = table.variables?.get(organizationId);
    const url = table.routes.get(organizationId);
    if (variable === undefined || url === undefined) return [];
    const named = privateRouteNameOf({ prefix, variable }).label;
    return named === label ? [{ url, variable, staged }] : [];
  });
  const [only, other] = found;
  if (only === undefined) {
    throw new OrganizationCopyConfigurationError(
      `Neither ${STAGED_ROUTE_ENV_PREFIX}${label}__${organizationId} nor ${PRIVATE_ROUTE_ENV_PREFIX}${label}__${organizationId} is set to a URL`,
    );
  }
  if (other !== undefined) {
    throw new OrganizationCopyConfigurationError(
      `Both ${only.variable} and ${other.variable} are set: remove the staged one once the route is live`,
    );
  }
  return only;
}

/**
 * The same database on the same host, whatever the protocol or port: `http://shared:8123/lw` and
 * `https://shared:8443/lw` are two interfaces to one database. The task also compares the two
 * servers' ids before it writes, for a host known by two names.
 */
function sameServer({ left, right }: { left: URL; right: URL }): boolean {
  return left.hostname === right.hostname && left.pathname === right.pathname;
}

/**
 * The source access the target dials: the shared URL's credentials, its host on the native port
 * (9440 over TLS, 9000 in the clear) unless `CLICKHOUSE_COPY_SOURCE_ADDRESS` names another.
 */
export function resolveOrganizationCopyEndpoints({
  source,
  organizationId,
  label,
  sharedPassword,
}: {
  source: Record<string, string | undefined>;
  organizationId: string;
  label: string;
  /** From `CLICKHOUSE_PASSWORD_FILE` when the shared URL carries no password. */
  sharedPassword?: string | undefined;
}): OrganizationCopyEndpoints {
  const sharedValue = source.CLICKHOUSE_URL;
  if (sharedValue === undefined || sharedValue.trim() === "") {
    throw new OrganizationCopyConfigurationError("CLICKHOUSE_URL is not set");
  }
  const shared = parsed({ value: sharedValue, variable: "CLICKHOUSE_URL" });
  const target = targetOf({ source, organizationId, label });
  const targetUrl = parsed({ value: target.url, variable: target.variable });
  if (sameServer({ left: shared, right: targetUrl })) {
    throw new OrganizationCopyConfigurationError(`${target.variable} names the shared server`);
  }
  const secure = shared.protocol === "https:";
  const address =
    source[COPY_SOURCE_ADDRESS_VARIABLE]?.trim() || `${shared.hostname}:${secure ? 9440 : 9000}`;
  return {
    sourceUrl: shared.toString(),
    sourceDatabase: databaseOf({ url: shared, variable: "CLICKHOUSE_URL" }),
    targetUrl: targetUrl.toString(),
    targetDatabase: databaseOf({ url: targetUrl, variable: target.variable }),
    targetVariable: target.variable,
    targetStaged: target.staged,
    access: {
      address,
      secure,
      user: decodeURIComponent(shared.username) || "default",
      password: decodeURIComponent(shared.password) || (sharedPassword ?? ""),
    },
  };
}
