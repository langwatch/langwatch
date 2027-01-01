/**
 * Who runs an organization's own ClickHouse server. A managed service refuses some of what a
 * self-run server takes, so the operator declares it per organization; nothing detects it.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import {
  PRIVATE_ROUTE_ENV_PREFIX,
  privateRouteNameOf,
  RETIRED_ROUTE_ENV_PREFIX,
  STAGED_ROUTE_ENV_PREFIX,
} from "./tenancy.ts";

/**
 * `CLICKHOUSE_SERVER_KIND__<label>__<organizationId>=managed`: covers the organization's staged,
 * live and retired route alike. No variable means `self-run`.
 */
export const SERVER_KIND_ENV_PREFIX = "CLICKHOUSE_SERVER_KIND__";

export type ClickHouseServerKind = "managed" | "self-run";

/**
 * The cluster a managed service names its own nodes by. `CLICKHOUSE_CLUSTER` names the shared
 * server's cluster and says nothing about this one.
 */
export const MANAGED_SERVER_CLUSTER = "default";

/**
 * What our ClickHouse image pins in its profile and a managed service takes only per statement: it
 * drops an insert equal to an earlier one, reads every partition for FINAL, and quotes counts. Not
 * `compatibility`: 26.3 lets it undo an explicit setting that equals the server's own default.
 */
export const MANAGED_SERVER_QUERY_SETTINGS = {
  deduplicate_insert: "backward_compatible_choice",
  defer_partition_pruning_after_final: 0,
  output_format_json_quote_64bit_integers: 0,
  // 26.3 fails some queries once it has compiled their filter: code 49, from about the third run.
  compile_expressions: 0,
} as const;

/** An organization's kind variable is not exactly `managed` or `self-run`, or is set twice. */
export class ServerKindUnreadableError extends Error {
  readonly code = "clickhouse_server_kind_unreadable";

  constructor(
    readonly organizationId: string,
    readonly variables: readonly string[],
  ) {
    super(
      `${variables.join(" and ")} must be one variable set to exactly "managed" or "self-run": ` +
        `refusing to guess what the ClickHouse server of organisation "${organizationId}" accepts`,
    );
    this.name = "ServerKindUnreadableError";
  }
}

export interface ServerKinds {
  readonly kinds: ReadonlyMap<string, ClickHouseServerKind>;
  /** Organization to every variable naming it, for a wrong value or a second variable. */
  readonly refused: ReadonlyMap<string, readonly string[]>;
}

/** Pure and total: a wrong value is kept as refused, for {@link serverKindOf} to raise. */
export function parseServerKinds(env: Readonly<Record<string, string | undefined>>): ServerKinds {
  const byOrganization = new Map<string, { variable: string; value: string }[]>();
  for (const [variable, value] of Object.entries(env)) {
    if (!variable.startsWith(SERVER_KIND_ENV_PREFIX) || value === undefined) continue;
    const { organizationId } = privateRouteNameOf({ prefix: SERVER_KIND_ENV_PREFIX, variable });
    const entries = byOrganization.get(organizationId) ?? [];
    byOrganization.set(organizationId, [...entries, { variable, value }]);
  }
  const kinds = new Map<string, ClickHouseServerKind>();
  const refused = new Map<string, readonly string[]>();
  for (const [organizationId, entries] of byOrganization) {
    const [only, second] = entries;
    if (second === undefined && (only?.value === "managed" || only?.value === "self-run")) {
      kinds.set(organizationId, only.value);
    } else {
      refused.set(
        organizationId,
        entries.map((entry) => entry.variable),
      );
    }
  }
  return { kinds, refused };
}

const ROUTE_ENV_PREFIXES = [
  PRIVATE_ROUTE_ENV_PREFIX,
  STAGED_ROUTE_ENV_PREFIX,
  RETIRED_ROUTE_ENV_PREFIX,
] as const;

/**
 * Each kind variable naming an organization that no live, staged or retired route variable names.
 * It compares names alone, so a route that cannot be used never stops it.
 */
export function serverKindsWithoutRoute(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const organizationsOf = (prefix: string) =>
    Object.keys(env)
      .filter((variable) => variable.startsWith(prefix) && env[variable] !== undefined)
      .map((variable) => ({
        variable,
        organizationId: privateRouteNameOf({ prefix, variable }).organizationId,
      }));
  const routed = new Set(
    ROUTE_ENV_PREFIXES.flatMap(organizationsOf).map(({ organizationId }) => organizationId),
  );
  return organizationsOf(SERVER_KIND_ENV_PREFIX)
    .filter(({ organizationId }) => !routed.has(organizationId))
    .map(({ variable }) => variable);
}

/** The organization's server kind; throws {@link ServerKindUnreadableError} where refused. */
export function serverKindOf({
  organizationId,
  parsed,
}: {
  organizationId: string;
  parsed: ServerKinds;
}): ClickHouseServerKind {
  const variables = parsed.refused.get(organizationId);
  if (variables !== undefined) throw new ServerKindUnreadableError(organizationId, variables);
  return parsed.kinds.get(organizationId) ?? "self-run";
}
