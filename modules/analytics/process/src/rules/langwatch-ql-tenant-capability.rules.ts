/**
 * Where the tenant capability travels, and where it must never be read again (ADR-200).
 * @see specs/lwql/isolation.feature
 */
import { LWQL_PROJECT_KEYS_VIEW } from "../features/provisioning/rules/lwql-scoped-view.rules.ts";
import { wrapperAlias } from "./langwatch-ql-wrapper-alias.rules.ts";
import { LWQL_LOCAL_KEY_MAP_TABLE } from "./lwql-local-key-map.rules.ts";

/** A custom setting name, and the capability: sha256 hex, comma-joined for a project set. */
const TENANT_SETTING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TENANT_CAPABILITY = /^[0-9a-f,]*$/;
/** A project id as the query log may name it: the characters ids are minted from. */
const PROJECT_ID = /^[A-Za-z0-9_-]+$/;
const DATABASE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HIDDEN = "[HIDDEN]";

/**
 * The key-map check's `throwIf` message: built here and nowhere else, so no caller can forge it.
 */
export const LWQL_KEY_MAP_INCOMPLETE = "lwql_key_map_incomplete";

/** The key-map check's own parameters: the run's project ids, and how many hashes it carries. */
export const LWQL_GUARD_PROJECTS_PARAMETER = "lwql_guard_projects";
export const LWQL_GUARD_COUNT_PARAMETER = "lwql_guard_count";

/** Whether a caller's statement claims one of the check's own parameter names. */
export type CallerKeyMapGuardParameterCheck =
  | { readonly kind: "clean" }
  | { readonly kind: "claims"; readonly name: string };

/**
 * The check's parameter a caller's statement declares or supplies: the check binds those names
 * itself, so a caller's value would be replaced without a word.
 */
export function checkCallerKeyMapGuardParameter({
  sql,
  parameters,
}: {
  sql: string;
  parameters?: Readonly<Record<string, unknown>> | undefined;
}): CallerKeyMapGuardParameterCheck {
  for (const name of [LWQL_GUARD_PROJECTS_PARAMETER, LWQL_GUARD_COUNT_PARAMETER]) {
    const supplied = parameters !== undefined && Object.hasOwn(parameters, name);
    if (supplied || new RegExp(`\\{\\s*${name}\\s*:`).test(sql)) {
      return { kind: "claims", name };
    }
  }
  return { kind: "clean" };
}

/** A run's key-map check: the server's database, and the projects its key map must cover. */
export interface LangWatchQLKeyMapGuard {
  readonly database: string;
  /** The key map is the server's local copy, of which only the last row of a project counts. */
  readonly isLocalCopy?: boolean;
  readonly projectIds: readonly string[];
}

/** A statement ready to send, and the parameters its own text declares beside the caller's. */
export interface LangWatchQLCapabilityStatement {
  readonly sql: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/**
 * The query log's comment for a run: the projects it is scoped to, never the capability. A run
 * scoped to no project is valid and reads zero rows, so it is named `lwql:project=`.
 */
export function lwqlLogComment({ projectIds }: { projectIds: readonly string[] }): string {
  if (!projectIds.every((id) => PROJECT_ID.test(id))) {
    throw new Error("A LangWatchQL project id is not safe to name in the query log");
  }
  return `lwql:project=${projectIds.join(",")}`;
}

/**
 * The check's predicate (plan §2.5, proven by the WP0 spikes): the projects the run's hashes
 * resolve to, one tenant each, must be exactly as many as the hashes it carries.
 */
function keyMapCheck({
  guard: { database, isLocalCopy = false },
  setting,
}: {
  guard: LangWatchQLKeyMapGuard;
  setting: string;
}): string {
  const table = isLocalCopy ? `${LWQL_LOCAL_KEY_MAP_TABLE} FINAL` : LWQL_PROJECT_KEYS_VIEW;
  return (
    `SELECT throwIf(\n` +
    `    (SELECT uniqExact(t) FROM (\n` +
    `       SELECT any(TenantId) AS t FROM ${database}.${table}\n` +
    `       WHERE has(splitByChar(',', getSetting('${setting}')), KeyHash)\n` +
    `       GROUP BY KeyHash HAVING uniqExact(TenantId) = 1)\n` +
    `     WHERE has({${LWQL_GUARD_PROJECTS_PARAMETER}:Array(String)}, t)) != {${LWQL_GUARD_COUNT_PARAMETER}:UInt32},\n` +
    `    '${LWQL_KEY_MAP_INCOMPLETE}') AS lwql_guard`
  );
}

/**
 * The statement with the capability and the log comment in its own trailing SETTINGS clause, in
 * the body, never the URL. A `keyMapGuard` cross-joins the key-map check, whose
 * build side runs before any row streams (plan §2.5). The validator refuses SETTINGS and throwIf.
 */
export function withTenantCapability({
  sql,
  setting,
  capability,
  projectIds,
  keyMapGuard,
}: {
  sql: string;
  setting: string;
  capability: string;
  projectIds: readonly string[];
  keyMapGuard?: LangWatchQLKeyMapGuard;
}): LangWatchQLCapabilityStatement {
  if (!TENANT_SETTING_NAME.test(setting)) {
    throw new Error("The LangWatchQL tenant setting is not a plain identifier");
  }
  if (!TENANT_CAPABILITY.test(capability)) {
    throw new Error("The LangWatchQL tenant capability is not lowercase hex");
  }
  const comment = lwqlLogComment({ projectIds });
  const statement = sql.replace(/[\s;]+$/, "");
  const settings = `SETTINGS ${setting} = '${capability}', log_comment = '${comment}'`;
  if (keyMapGuard === undefined) return { sql: `${statement}\n${settings}`, parameters: {} };

  if (!DATABASE_NAME.test(keyMapGuard.database)) {
    throw new Error("The LangWatchQL key map database is not a plain identifier");
  }
  const hashes = capability.split(",").filter((hash) => hash !== "");
  const alias = wrapperAlias({ sql: statement, base: "q" });
  // A newline before the closing parenthesis, so a caller's trailing `--` comment stays closed.
  return {
    sql:
      `SELECT ${alias}.* FROM (\n${statement}\n) AS ${alias}\n` +
      `CROSS JOIN (\n${keyMapCheck({ guard: keyMapGuard, setting })}\n) AS lwql_g\n` +
      settings,
    parameters: {
      [LWQL_GUARD_PROJECTS_PARAMETER]: [...keyMapGuard.projectIds],
      [LWQL_GUARD_COUNT_PARAMETER]: new Set(hashes).size,
    },
  };
}

/** `text` with the joined capability and each of its hashes replaced, longest first. */
export function withoutTenantCapability({
  text,
  capability,
}: {
  text: string;
  capability: string;
}): string {
  const values = [capability, ...capability.split(",")].filter((value) => value !== "");
  return values.reduce((hidden, value) => hidden.replaceAll(value, HIDDEN), text);
}
