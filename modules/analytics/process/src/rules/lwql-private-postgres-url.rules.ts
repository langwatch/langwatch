/**
 * The PostgreSQL login a managed ClickHouse reads LangWatch's PostgreSQL datasets with, from
 * `LWQL_PRIVATE_POSTGRES_URL__<label>__<organizationId>`. Only the upgrade and the tasks are given
 * it, and no value is ever echoed: callers log variable names only (ADR-200).
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import type { LwqlPostgresCredentials } from "../repositories/langwatch-ql-provisioning.repository.ts";
import { LWQL_PRIVATE_POSTGRES_URL_ENV_PREFIX } from "./lwql-default-credentials.rules.ts";
import { organizationVariablesOf } from "./lwql-organization-variables.rules.ts";
import type { LwqlFamilyNameSplit } from "./lwql-private-reader.rules.ts";

const POSTGRES_PROTOCOLS: ReadonlySet<string> = new Set(["postgresql:", "postgres:"]);
const POSTGRES_PORT = 5432;

/** The organisation's login, the variables that made it unreadable, or none set. */
export type LwqlPrivatePostgresLoginResult =
  | { readonly kind: "login"; readonly variable: string; readonly login: LwqlPostgresCredentials }
  | { readonly kind: "refused"; readonly variables: readonly string[] }
  | { readonly kind: "absent" };

export interface LwqlPrivatePostgresLogins {
  /** Every organisation a variable names, with its login or the variables refused. */
  readonly byOrganization: ReadonlyMap<
    string,
    Exclude<LwqlPrivatePostgresLoginResult, { kind: "absent" }>
  >;
  /** Variables naming no organisation: warn by name, change nothing. */
  readonly ignored: readonly string[];
}

/** Whether a password sent to this ClickHouse travels unencrypted beyond this machine. */
export function isSentInClear({ url }: { url: string }): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(hostname);
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
}

/**
 * The login a URL names in full, or none. A URL with parameters is none: a named collection holds
 * no `sslmode` or other option, so using the rest would drop what the operator asked for.
 */
function findLogin(value: string): LwqlPostgresCredentials | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (!POSTGRES_PROTOCOLS.has(url.protocol) || url.search !== "" || url.hash !== "") {
    return undefined;
  }
  const login = {
    host: url.hostname,
    port: url.port === "" ? POSTGRES_PORT : Number(url.port),
    database: decoded(url.pathname.replace(/^\//, "")),
    user: decoded(url.username),
    password: decoded(url.password),
  };
  const isWhole = [login.host, login.database, login.user, login.password].every(Boolean);
  return isWhole && !login.database.includes("/") ? login : undefined;
}

/** Pure and total; two variables naming one organisation refuse it, as either would be a guess. */
export function parsePrivatePostgresLogins({
  source,
  nameOf,
}: {
  source: Readonly<Record<string, string | undefined>>;
  nameOf: LwqlFamilyNameSplit;
}): LwqlPrivatePostgresLogins {
  const variables = organizationVariablesOf({
    source,
    prefix: LWQL_PRIVATE_POSTGRES_URL_ENV_PREFIX,
    nameOf,
  });
  const byOrganization = new Map(
    [...variables.byOrganization].map(([organizationId, entries]) => {
      const [first] = entries;
      const login = first && entries.length === 1 ? findLogin(first.value) : undefined;
      return [
        organizationId,
        first && login
          ? ({ kind: "login", variable: first.variable, login } as const)
          : ({ kind: "refused", variables: entries.map(({ variable }) => variable) } as const),
      ] as const;
    }),
  );
  return { byOrganization, ignored: variables.ignored };
}

export function privatePostgresLoginOf({
  organizationId,
  parsed,
}: {
  organizationId: string;
  parsed: LwqlPrivatePostgresLogins;
}): LwqlPrivatePostgresLoginResult {
  return parsed.byOrganization.get(organizationId) ?? { kind: "absent" };
}

/** The variable an operator sets for this organisation, by name. */
export function privatePostgresUrlVariableOf({
  organizationId,
}: {
  organizationId: string;
}): string {
  return `${LWQL_PRIVATE_POSTGRES_URL_ENV_PREFIX}<label>__${organizationId}`;
}
