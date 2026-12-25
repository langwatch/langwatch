/**
 * The administrator of an organization's managed ClickHouse server, which only tasks sign in as:
 * the app's own route names a user that can neither change the schema nor manage users.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { parseServerKinds, serverKindOf } from "./serverKind.ts";
import {
  parseRoutingTable,
  PRIVATE_ROUTE_ENV_PREFIX,
  RETIRED_ROUTE_ENV_PREFIX,
  STAGED_ROUTE_ENV_PREFIX,
} from "./tenancy.ts";

/**
 * `CLICKHOUSE_ADMIN_URL__<label>__<organizationId>=<url>`: the server the organization's route
 * names, signed in as its administrator. Not set, tasks sign in with the route itself.
 */
export const ADMIN_ROUTE_ENV_PREFIX = "CLICKHOUSE_ADMIN_URL__";

/** An administrator's URL that does not fit the organization's route: no server is touched. */
export class AdminRouteUnusableError extends Error {
  readonly code = "clickhouse_admin_route_unusable";

  constructor({ variable, reason }: { variable: string; reason: string }) {
    super(`${variable} ${reason}`);
    this.name = "AdminRouteUnusableError";
  }
}

export interface AdministeredRoute {
  /** What a task signs in with: the administrator's URL, or the route itself. */
  readonly url: string;
  /** The app's own URL, whose user a task makes; absent where the route is all there is. */
  readonly appUrl?: string;
}

/** What a user or database that a task names in a statement may be called. */
const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const SHARED_URL_VARIABLE = "CLICKHOUSE_URL";

const ROUTE_FAMILIES = [
  PRIVATE_ROUTE_ENV_PREFIX,
  STAGED_ROUTE_ENV_PREFIX,
  RETIRED_ROUTE_ENV_PREFIX,
  ADMIN_ROUTE_ENV_PREFIX,
] as const;

/** A URL without a user signs in as `default`. */
function userOf(url: URL): string {
  return decodeURIComponent(url.username) || "default";
}

/** Why the administrator's URL cannot stand beside the route; undefined where the two fit. */
function mismatchOf({ admin, app }: { admin: URL; app: URL }): string | undefined {
  if (admin.protocol !== "https:" || app.protocol !== "https:") {
    return "needs https, in its own URL and in the organization's route";
  }
  if (admin.host !== app.host || admin.pathname !== app.pathname) {
    return "names another server or database than the organization's route";
  }
  if (app.username === "" || app.password === "") {
    return "needs a user and a password in the organization's route, for the app to sign in";
  }
  if (userOf(admin) === userOf(app)) {
    return "names the same user as the organization's route: the app needs one of its own";
  }
  const named = [userOf(app), app.pathname.slice(1)];
  if (!named.every((name) => PLAIN_NAME.test(name))) {
    return "needs a user and a database of letters, digits and underscores in the organization's route";
  }
  return undefined;
}

/**
 * The variables that sign in to the app's server as the app's user, the route's own and the shared
 * server's included. One host is one server, whatever the port or the protocol.
 */
function routesOfUser({
  app,
  env,
}: {
  app: URL;
  env: Readonly<Record<string, string | undefined>>;
}): { variable: string; isSame: boolean }[] {
  return Object.entries(env).flatMap(([variable, value = ""]) => {
    const isRoute = ROUTE_FAMILIES.some((prefix) => variable.startsWith(prefix));
    if (!isRoute && variable !== SHARED_URL_VARIABLE) return [];
    if (!URL.canParse(value.trim())) return [];
    const other = new URL(value.trim());
    if (other.hostname !== app.hostname || userOf(other) !== userOf(app)) return [];
    const isSame = other.pathname === app.pathname && other.password === app.password;
    return [{ variable, isSame }];
  });
}

/** An organization's route as a task uses it. Errors name the variable, never its value. */
export function administeredRouteOf({
  organizationId,
  route,
  env,
}: {
  organizationId: string;
  route: string;
  env: Readonly<Record<string, string | undefined>>;
}): AdministeredRoute {
  const table = parseRoutingTable({ ...env }, { prefix: ADMIN_ROUTE_ENV_PREFIX });
  const malformed = table.malformed?.get(organizationId);
  if (malformed !== undefined) {
    throw new AdminRouteUnusableError({ variable: malformed, reason: "is not a URL" });
  }
  const url = table.routes.get(organizationId);
  if (url === undefined) return { url: route };
  const variable = table.variables?.get(organizationId) ?? ADMIN_ROUTE_ENV_PREFIX;
  const refuse = (reason: string) => new AdminRouteUnusableError({ variable, reason });

  if (serverKindOf({ organizationId, parsed: parseServerKinds(env) }) !== "managed") {
    throw refuse("is only for a server that CLICKHOUSE_SERVER_KIND declares managed");
  }
  const app = new URL(route);
  const mismatch = mismatchOf({ admin: new URL(url), app });
  if (mismatch !== undefined) throw refuse(mismatch);
  // Each upgrade would give a shared user one route's rights and take the other's away.
  const routes = routesOfUser({ app, env });
  if (routes.some(({ isSame }) => !isSame)) {
    throw refuse(
      `is refused: ${routes.map((each) => each.variable).join(" and ")} sign in to one server as the same user, with another database or password. Give each organization a user of its own`,
    );
  }
  return { url, appUrl: route };
}
