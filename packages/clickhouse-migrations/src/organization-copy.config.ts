/**
 * Where an organization copy reads and writes, from the task's environment: the shared server
 * (`CLICKHOUSE_URL`) and the organization's staged, live or retired route. Errors name variables,
 * never their values. Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import {
  ADMIN_ROUTE_ENV_PREFIX,
  administeredRouteOf,
  isPlacementId,
  parseRetiredRoutingTable,
  parseRoutingTable,
  parseStagedRoutingTable,
  type ClickHouseServerKind,
  parseServerKinds,
  PRIVATE_ROUTE_ENV_PREFIX,
  privateRouteNameOf,
  RETIRED_ROUTE_ENV_PREFIX,
  serverKindOf,
  STAGED_ROUTE_ENV_PREFIX,
  type RoutingTable,
} from "@langwatch/clickhouse-client";

import type { CopySourceAccess } from "./organization-copy.report.ts";

/** `host:port` the target server dials for the source server's native protocol. */
export const COPY_SOURCE_ADDRESS_VARIABLE = "CLICKHOUSE_COPY_SOURCE_ADDRESS";

/** `host:port` the shared server dials for a managed target's native protocol. */
export const COPY_TARGET_ADDRESS_VARIABLE = "CLICKHOUSE_COPY_TARGET_ADDRESS";

export interface OrganizationCopyEndpoints {
  /** The shared server's HTTP URL, with its database, for counts and the catalogue. */
  readonly sourceUrl: string;
  readonly sourceDatabase: string;
  readonly targetUrl: string;
  /** The app's own URL where `targetUrl` signs in as the managed target's administrator. */
  readonly targetAppUrl?: string;
  readonly targetDatabase: string;
  /** The variable the target came from, by name. */
  readonly targetVariable: string;
  readonly targetStaged: boolean;
  /** A managed target is filled by shared: it has no remote() and must not reach shared. */
  readonly targetKind: ClickHouseServerKind;
  /** How the target dials shared, or how shared dials a managed target. */
  readonly access: CopySourceAccess;
}

/** Where a copy back to shared reads and writes: the organization's own server, then shared. */
export interface OrganizationCopyBackEndpoints {
  /** The organization's own server's HTTP URL, with its database. */
  readonly sourceUrl: string;
  readonly sourceDatabase: string;
  /** The variable the source came from, by name. */
  readonly sourceVariable: string;
  /**
   * True once the live route is gone and only the retired variable names the server: shared
   * takes the organization's writes again.
   */
  readonly sourceRetired: boolean;
  /** The shared server's HTTP URL, with its database. */
  readonly targetUrl: string;
  readonly targetDatabase: string;
  /** How shared dials the organization's server: that server's URL credentials, never shared's. */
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

/** One family of route variables; `first` tells which of the two a found route came from. */
interface RouteFamily {
  readonly table: RoutingTable;
  readonly prefix: string;
  readonly first: boolean;
}

/**
 * The organization's route under `label` in either of two families. Both at once is refused, and
 * so is any entry for the organization under another label, a malformed one included: the stores
 * route by that entry, so a route under `label` is not the one they use.
 */
function routeOf({
  families,
  organizationId,
  label,
  bothSet,
}: {
  families: readonly [RouteFamily, RouteFamily];
  organizationId: string;
  label: string;
  /** What the operator does when both families name the organization. */
  bothSet: string;
}): { url: string; variable: string; first: boolean } {
  const named = families.flatMap(({ table, prefix, first }) =>
    [table.variables?.get(organizationId), table.malformed?.get(organizationId)].flatMap(
      (variable) =>
        variable === undefined
          ? []
          : [{ variable, first, ...privateRouteNameOf({ prefix, variable }) }],
    ),
  );
  const elsewhere = named.find((entry) => entry.label !== label);
  if (elsewhere !== undefined) {
    throw new OrganizationCopyConfigurationError(
      `${elsewhere.variable} names ${organizationId} under the label "${elsewhere.label}", not "${label}"`,
    );
  }
  // A malformed entry still names the organization, so it counts as set beside the other family.
  const [one, two] = [named.find((entry) => entry.first), named.find((entry) => !entry.first)];
  if (one !== undefined && two !== undefined) {
    throw new OrganizationCopyConfigurationError(
      `Both ${one.variable} and ${two.variable} are set: ${bothSet}`,
    );
  }
  const found = families.flatMap(({ table, prefix, first }) => {
    const variable = table.variables?.get(organizationId);
    const url = table.routes.get(organizationId);
    if (variable === undefined || url === undefined) return [];
    const named = privateRouteNameOf({ prefix, variable }).label;
    return named === label ? [{ url, variable, first }] : [];
  });
  const [only, other] = found;
  if (only === undefined) {
    const [one, two] = families.map(({ prefix }) => `${prefix}${label}__${organizationId}`);
    throw new OrganizationCopyConfigurationError(`Neither ${one} nor ${two} is set to a URL`);
  }
  if (other !== undefined) {
    throw new OrganizationCopyConfigurationError(
      `Both ${only.variable} and ${other.variable} are set: ${bothSet}`,
    );
  }
  return only;
}

/**
 * The same database at the same host and port. Two ports on one host can be two servers, and two
 * interfaces to one server (8123 and 8443) are caught by the task, which compares the servers' ids
 * before it writes.
 */
function sameServer({ left, right }: { left: URL; right: URL }): boolean {
  return left.host === right.host && sameDatabase({ left, right });
}

/** A URL that names no database reaches `default`. */
function sameDatabase({ left, right }: { left: URL; right: URL }): boolean {
  const nameOf = (url: URL) => url.pathname.replaceAll("/", "") || "default";
  return nameOf(left) === nameOf(right);
}

/**
 * As `sameServer`, and the plain and the TLS port of one host too. A server under two host names is
 * not recognised.
 */
function mayBeSameServer({ left, right }: { left: URL; right: URL }): boolean {
  if (sameServer({ left, right })) return true;
  const isOtherPort = left.protocol !== right.protocol;
  return isOtherPort && left.hostname === right.hostname && sameDatabase({ left, right });
}

/**
 * Refuses a staged route to the server and database of another organization: a move would replace
 * that organization's row policies. One that cannot be read could be that one, so it stops too.
 */
function assertOwnServer({
  source,
  organizationId,
  variable,
  server,
}: {
  source: Record<string, string | undefined>;
  organizationId: string;
  variable: string;
  server: URL;
}): void {
  for (const { variables, routes, malformed } of [
    parseRoutingTable(source),
    parseStagedRoutingTable(source),
  ]) {
    const [unreadable] = [...(malformed ?? [])].filter(([id]) => id !== organizationId);
    if (unreadable !== undefined) {
      throw new OrganizationCopyConfigurationError(
        `${unreadable[1]} is not a URL, so ${variable} cannot be compared with it`,
      );
    }
    for (const [id, other] of variables ?? []) {
      const url = parsed({ value: routes.get(id) ?? "", variable: other });
      if (id === organizationId || !mayBeSameServer({ left: url, right: server })) continue;
      throw new OrganizationCopyConfigurationError(
        `${variable} names the same server and database as ${other}: each organization needs its own`,
      );
    }
  }
}

/** The shared server's URL, refused when unset. */
function sharedOf({ source }: { source: Record<string, string | undefined> }): URL {
  const value = source.CLICKHOUSE_URL;
  if (value === undefined || value.trim() === "") {
    throw new OrganizationCopyConfigurationError("CLICKHOUSE_URL is not set");
  }
  return parsed({ value, variable: "CLICKHOUSE_URL" });
}

/**
 * How one server dials the other: its URL's credentials, its host on the native port (9440 over
 * TLS, 9000 in the clear) unless `addressVariable` names another. A managed service picks its own
 * native port, so its address is asked for, never assumed.
 */
function accessOf({
  source,
  server,
  password,
  addressVariable = COPY_SOURCE_ADDRESS_VARIABLE,
  kind = "self-run",
}: {
  source: Record<string, string | undefined>;
  server: URL;
  /** Used when the URL carries no password. */
  password: string | undefined;
  /** The variable naming the dialled server's native address. */
  addressVariable?: string;
  /** The dialled server's kind. */
  kind?: ClickHouseServerKind;
}): CopySourceAccess {
  const secure = server.protocol === "https:";
  const address = source[addressVariable]?.trim() ?? "";
  if (kind === "managed" && address === "") {
    throw new OrganizationCopyConfigurationError(
      `${addressVariable} is not set: name the managed server's native TLS address as host:port`,
    );
  }
  if (kind === "managed" && !secure) {
    throw new OrganizationCopyConfigurationError(
      "The managed server's URL is not https: its login would cross the network in the clear",
    );
  }
  return {
    address: address || `${server.hostname}:${secure ? 9440 : 9000}`,
    secure,
    user: decodeURIComponent(server.username) || "default",
    password: decodeURIComponent(server.password) || (password ?? ""),
  };
}

/** The shared server as the source and the organization's staged or live route as the target. */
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
  const shared = sharedOf({ source });
  const target = routeOf({
    families: [
      { table: parseStagedRoutingTable(source), prefix: STAGED_ROUTE_ENV_PREFIX, first: true },
      { table: parseRoutingTable(source), prefix: PRIVATE_ROUTE_ENV_PREFIX, first: false },
    ],
    organizationId,
    label,
    bothSet: "remove the staged one once the route is live",
  });
  const administered = administeredRouteOf({ organizationId, route: target.url, env: source });
  const targetUrl = parsed({ value: administered.url, variable: target.variable });
  if (sameServer({ left: shared, right: targetUrl })) {
    throw new OrganizationCopyConfigurationError(`${target.variable} names the shared server`);
  }
  const targetKind = serverKindOf({ organizationId, parsed: parseServerKinds(source) });
  return {
    sourceUrl: shared.toString(),
    sourceDatabase: databaseOf({ url: shared, variable: "CLICKHOUSE_URL" }),
    targetUrl: targetUrl.toString(),
    ...(administered.appUrl === undefined ? {} : { targetAppUrl: administered.appUrl }),
    targetDatabase: databaseOf({ url: targetUrl, variable: target.variable }),
    targetVariable: target.variable,
    targetStaged: target.first,
    targetKind,
    access:
      targetKind === "managed"
        ? accessOf({
            source,
            server: targetUrl,
            password: undefined,
            addressVariable: COPY_TARGET_ADDRESS_VARIABLE,
            kind: targetKind,
          })
        : accessOf({ source, server: shared, password: sharedPassword }),
  };
}

/**
 * The organization's live route before the flip back, or its retired route after it, as the
 * source, and shared as the target. Both at once, neither, or a source that is shared is refused.
 */
export function resolveOrganizationCopyBackEndpoints({
  source,
  organizationId,
  label,
}: {
  source: Record<string, string | undefined>;
  organizationId: string;
  label: string;
}): OrganizationCopyBackEndpoints {
  const shared = sharedOf({ source });
  const route = routeOf({
    families: [
      { table: parseRoutingTable(source), prefix: PRIVATE_ROUTE_ENV_PREFIX, first: true },
      { table: parseRetiredRoutingTable(source), prefix: RETIRED_ROUTE_ENV_PREFIX, first: false },
    ],
    organizationId,
    label,
    bothSet: "rename the live one to the retired one when the route flips back",
  });
  const administered = administeredRouteOf({ organizationId, route: route.url, env: source });
  const sourceUrl = parsed({ value: administered.url, variable: route.variable });
  if (sameServer({ left: shared, right: sourceUrl })) {
    throw new OrganizationCopyConfigurationError(`${route.variable} names the shared server`);
  }
  return {
    sourceUrl: sourceUrl.toString(),
    sourceDatabase: databaseOf({ url: sourceUrl, variable: route.variable }),
    sourceVariable: route.variable,
    sourceRetired: !route.first,
    targetUrl: shared.toString(),
    targetDatabase: databaseOf({ url: shared, variable: "CLICKHOUSE_URL" }),
    access: accessOf({
      source,
      server: sourceUrl,
      password: undefined,
      kind: serverKindOf({ organizationId, parsed: parseServerKinds(source) }),
    }),
  };
}

/** Where a move reads and writes: the two servers, and how the one that copies dials the other. */
export interface OrganizationMoveEndpoints {
  readonly direction: "out" | "back";
  readonly shared: { readonly url: string; readonly database: string };
  /** The organization's staged server, which every process holds the route of. */
  readonly staged: {
    readonly url: string;
    readonly database: string;
    /** A managed server's own URL of the app, whose rights the move takes and gives back. */
    readonly appUrl?: string;
  };
  readonly isStagedManaged: boolean;
  readonly access: CopySourceAccess;
}

/** Both ways use the staged route: a live one would serve the organization whatever is recorded. */
export function resolveOrganizationMoveEndpoints({
  source,
  organizationId,
  label,
  direction,
  isUndo = false,
  sharedPassword,
}: {
  source: Record<string, string | undefined>;
  organizationId: string;
  label: string;
  direction: "out" | "back";
  /** Whether a move is only undone. */
  isUndo?: boolean;
  /** From `CLICKHOUSE_PASSWORD_FILE` when the shared URL carries no password. */
  sharedPassword?: string | undefined;
}): OrganizationMoveEndpoints {
  const out = resolveOrganizationCopyEndpoints({ source, organizationId, label, sharedPassword });
  if (!out.targetStaged) {
    throw new OrganizationCopyConfigurationError(
      `${out.targetVariable} is a live route, which only a restart changes: a move needs ${STAGED_ROUTE_ENV_PREFIX}${label}__${organizationId}`,
    );
  }
  const endpoints = moveEndpointsOf({ source, organizationId, label, direction, out });
  // Only a move there writes row policies. The routes of others keep no organization from leaving.
  if (direction === "out" && !isUndo) {
    const server = new URL(out.targetUrl);
    assertOwnServer({ source, organizationId, variable: out.targetVariable, server });
  }
  return endpoints;
}

/** The two servers of a group's move: shared, and the placement by its live route. */
export function resolvePlacementMoveEndpoints({
  source,
  placementId,
  direction,
  sharedPassword,
}: {
  source: Record<string, string | undefined>;
  placementId: string;
  direction: "out" | "back";
  /** From `CLICKHOUSE_PASSWORD_FILE` when the shared URL carries no password. */
  sharedPassword?: string | undefined;
}): OrganizationMoveEndpoints {
  const variable = parseRoutingTable(source).variables?.get(placementId);
  if (!isPlacementId(placementId) || variable === undefined) {
    throw new OrganizationCopyConfigurationError(
      `${placementId} is no placement this process has a ${PRIVATE_ROUTE_ENV_PREFIX} variable for`,
    );
  }
  const { label } = privateRouteNameOf({ prefix: PRIVATE_ROUTE_ENV_PREFIX, variable });
  const organizationId = placementId;
  const out = resolveOrganizationCopyEndpoints({ source, organizationId, label, sharedPassword });
  if (out.targetStaged) {
    throw new OrganizationCopyConfigurationError(`${out.targetVariable} is not a live route`);
  }
  return moveEndpointsOf({ source, organizationId, label, direction, out });
}

function moveEndpointsOf({
  source,
  organizationId,
  label,
  direction,
  out,
}: {
  source: Record<string, string | undefined>;
  organizationId: string;
  label: string;
  direction: "out" | "back";
  out: OrganizationCopyEndpoints;
}): OrganizationMoveEndpoints {
  const isStagedManaged = out.targetKind === "managed";
  if (isStagedManaged && out.targetAppUrl === undefined) {
    throw new OrganizationCopyConfigurationError(
      `${ADMIN_ROUTE_ENV_PREFIX}${label}__${organizationId} is not set: a move closes the managed server for the app's own user, so the app must not be its administrator`,
    );
  }
  const staged = new URL(out.targetUrl);
  // Shared dials a managed server either way, and a self-run one to take its rows back.
  const access =
    direction === "out" || isStagedManaged
      ? out.access
      : accessOf({ source, server: staged, password: undefined });
  return {
    direction,
    shared: { url: out.sourceUrl, database: out.sourceDatabase },
    staged: {
      url: out.targetUrl,
      database: out.targetDatabase,
      ...(out.targetAppUrl === undefined ? {} : { appUrl: out.targetAppUrl }),
    },
    isStagedManaged,
    access,
  };
}
