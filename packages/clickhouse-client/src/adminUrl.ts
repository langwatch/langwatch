/**
 * The administrator of an organization's managed ClickHouse server, which only tasks sign in as:
 * the app's own route names a user that can neither change the schema nor manage users.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { parseServerKinds, serverKindOf } from "./serverKind.ts";
import { parseRoutingTable } from "./tenancy.ts";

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
  const [admin, app] = [new URL(url), new URL(route)];
  if (admin.host !== app.host || admin.pathname !== app.pathname) {
    throw refuse("names another server or database than the organization's route");
  }
  if (app.username === "" || app.password === "") {
    throw refuse("needs a user and a password in the organization's route, for the app to sign in");
  }
  if (admin.username === app.username) {
    throw refuse("names the same user as the organization's route: the app needs one of its own");
  }
  return { url, appUrl: route };
}
