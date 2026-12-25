/**
 * The app's own user of a managed server. It reads and writes the rows of one database and can
 * neither change the schema, manage users nor send rows elsewhere; tasks sign in as administrator.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createHash } from "node:crypto";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type ClickHouseClient,
  ClickHouseError,
  ClickHouseLogLevel,
  createClient,
} from "@clickhouse/client";
import { createLogger } from "@langwatch/observability";

import { assertAccessIdentifier } from "./access-model/access-identity.ts";

const logger = createLogger("langwatch:clickhouse:managed-app-user");

/**
 * What the app may change. All of it is on the user's default role and none on the user itself,
 * so one statement on the role takes every write right away.
 */
export const MANAGED_APP_WRITE_RIGHTS = [
  "INSERT",
  "ALTER UPDATE",
  "ALTER DELETE",
  "ALTER MATERIALIZE COLUMN",
  "ALTER MATERIALIZE INDEX",
  "ALTER MATERIALIZE TTL",
  "OPTIMIZE",
] as const;

/** Roles a move of the organization gives the user for its own time; they are not this step's. */
const MOVE_ROLE_PREFIX = "langwatch_move_";
const AUTHENTICATION_FAILED = "516";
/** A new user or right reaches every replica within a second or two. */
const SIGN_IN_ATTEMPTS = 20;
const SIGN_IN_WAIT_MS = 500;

/** The role that holds the app's write rights. */
export function managedAppWriteRoleOf({ user }: { user: string }): string {
  return `${user}_write`;
}

/** One right as `system.grants` lists it; `isRole` where the write role holds it. */
interface HeldRight {
  readonly isRole: boolean;
  readonly right: string;
  readonly database: string | null;
  readonly table: string | null;
  /** A right taken back from a wider one, which `system.grants` lists as a row of its own. */
  readonly isTakenBack: boolean;
}

/** What the server says of the user and its role now. */
interface ManagedAppUserState {
  readonly hasUser: boolean;
  readonly hasRole: boolean;
  readonly rights: readonly HeldRight[];
  readonly roles: readonly { readonly name: string; readonly isDefault: boolean }[];
}

/** What gives one holder its rights on the database and takes every other right from it. */
function rightsStatements({
  holder,
  wanted,
  held,
  database,
}: {
  holder: string;
  wanted: readonly string[];
  held: readonly HeldRight[];
  database: string;
}): string[] {
  const isWanted = (each: HeldRight) =>
    each.database === database && each.table === null && wanted.includes(each.right);
  const extra = held.filter((each) => !each.isTakenBack && !isWanted(each));
  const missing = wanted.filter((right) => {
    const rows = held.filter((each) => each.right === right);
    return rows.some(({ isTakenBack }) => isTakenBack) || !rows.some(isWanted);
  });
  return [
    ...extra.map(
      ({ right, database: on, table }) =>
        `REVOKE ${right} ON ${on ?? "*"}.${table ?? "*"} FROM ${holder}`,
    ),
    ...(missing.length === 0 ? [] : [`GRANT ${missing.join(", ")} ON ${database}.* TO ${holder}`]),
  ];
}

/** What leaves the write role as the user's one default role, and a move's roles as they are. */
function roleStatements({
  user,
  role,
  roles,
}: {
  user: string;
  role: string;
  roles: ManagedAppUserState["roles"];
}): string[] {
  const isHeld = roles.some(({ name }) => name === role);
  const isOnlyDefault =
    isHeld && roles.every(({ name, isDefault }) => isDefault === (name === role));
  return [
    ...roles
      .filter(({ name }) => name !== role && !name.startsWith(MOVE_ROLE_PREFIX))
      .map(({ name }) => `REVOKE \`${name}\` FROM ${user}`),
    ...(isHeld ? [] : [`GRANT ${role} TO ${user}`]),
    ...(isOnlyDefault ? [] : [`ALTER USER ${user} DEFAULT ROLE ${role}`]),
  ];
}

/** The statements that bring the user to its rights and nothing more; none when all is right. */
function managedAppUserStatements({
  user,
  passwordSha256Hex,
  database,
  state,
}: {
  user: string;
  passwordSha256Hex: string;
  database: string;
  state: ManagedAppUserState;
}): string[] {
  assertAccessIdentifier({ value: user, role: "user" });
  assertAccessIdentifier({ value: database, role: "database" });
  const role = managedAppWriteRoleOf({ user });
  const heldBy = (isRole: boolean) => state.rights.filter((right) => right.isRole === isRole);
  return [
    ...(state.hasUser
      ? []
      : [`CREATE USER ${user} IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`]),
    ...(state.hasRole ? [] : [`CREATE ROLE ${role}`]),
    ...rightsStatements({ holder: user, wanted: ["SELECT"], held: heldBy(false), database }),
    ...rightsStatements({
      holder: role,
      wanted: MANAGED_APP_WRITE_RIGHTS,
      held: heldBy(true),
      database,
    }),
    ...roleStatements({ user, role, roles: state.roles }),
  ];
}

async function stateOf({
  client,
  user,
}: {
  client: Pick<ClickHouseClient, "query">;
  user: string;
}): Promise<ManagedAppUserState> {
  const role = managedAppWriteRoleOf({ user });
  const rows = async <Row>(query: string): Promise<Row[]> => {
    const result = await client.query({
      query,
      query_params: { user, role },
      format: "JSONEachRow",
    });
    return result.json<Row>();
  };
  const [known] = await rows<{ hasUser: boolean; hasRole: boolean }>(
    `SELECT (SELECT count() FROM system.users WHERE name = {user:String}) > 0 AS hasUser,
      (SELECT count() FROM system.roles WHERE name = {role:String}) > 0 AS hasRole`,
  );
  const rights = await rows<HeldRight>(
    `SELECT role_name IS NOT NULL AS isRole, toString(access_type) AS right, database, table,
      is_partial_revoke AS isTakenBack FROM system.grants WHERE user_name = {user:String} OR role_name = {role:String}`,
  );
  const roles = await rows<{ name: string; isDefault: boolean | number }>(
    `SELECT granted_role_name AS name, granted_role_is_default AS isDefault
      FROM system.role_grants WHERE user_name = {user:String} ORDER BY name`,
  );
  return {
    hasUser: Boolean(known?.hasUser),
    hasRole: Boolean(known?.hasRole),
    rights: rights.map((each) => ({
      ...each,
      isRole: Boolean(each.isRole),
      isTakenBack: Boolean(each.isTakenBack),
    })),
    roles: roles.map(({ name, isDefault }) => ({ name, isDefault: Boolean(isDefault) })),
  };
}

/** A managed server's route cannot change the schema, and no administrator is set beside it. */
export class AdministratorMissingError extends Error {
  readonly code = "clickhouse_administrator_missing";

  constructor({ variables }: { variables: readonly string[] }) {
    super(
      `Set ${variables.join(" and ")} where the upgrade runs: the organization's route signs in to its managed ClickHouse as a user that cannot create tables, or not at all. Nothing was migrated`,
    );
    this.name = "AdministratorMissingError";
  }
}

/** The managed endpoints whose sign-in cannot change the schema; one that is down is not told. */
export async function managedServersWithoutAdministrator<
  Endpoint extends { readonly url: string; readonly adminVariable?: string },
>({ endpoints }: { endpoints: readonly Endpoint[] }): Promise<Endpoint[]> {
  const found = await Promise.all(
    endpoints.map(async (endpoint) =>
      endpoint.adminVariable === undefined || (await createsTables(endpoint)) ? [] : [endpoint],
    ),
  );
  return found.flat();
}

/**
 * Throws, before any server is migrated, where a managed server would be reached as the app's own
 * user. A server that does not answer is left to the migration, which waits for it.
 */
export async function assertManagedServersAdministered({
  endpoints,
}: {
  endpoints: readonly { readonly url: string; readonly adminVariable?: string }[];
}): Promise<void> {
  const missing = await managedServersWithoutAdministrator({ endpoints });
  const variables = missing.flatMap(({ adminVariable }) => adminVariable ?? []);
  if (variables.length > 0) throw new AdministratorMissingError({ variables });
}

async function createsTables({ url }: { url: string }): Promise<boolean> {
  const database = new URL(url).pathname.replace(/^\//, "") || "default";
  assertAccessIdentifier({ value: database, role: "database" });
  const client = createClient({ url, log: { level: ClickHouseLogLevel.OFF } });
  try {
    const { stream } = await client.exec({ query: `CHECK GRANT CREATE TABLE ON ${database}.*` });
    return (await text(stream)).trim() !== "0";
  } catch (error) {
    return !(error instanceof ClickHouseError && error.code === AUTHENTICATION_FAILED);
  } finally {
    await client.close();
  }
}

/** Whether the app's URL signs in; false where the server refuses its password. */
async function signsIn({ appUrl }: { appUrl: string }): Promise<boolean> {
  const client = createClient({ url: appUrl, log: { level: ClickHouseLogLevel.OFF } });
  try {
    await (await client.query({ query: "SELECT 1", format: "JSONEachRow" })).json();
    return true;
  } catch (error) {
    if (error instanceof ClickHouseError && error.code === AUTHENTICATION_FAILED) return false;
    throw error;
  } finally {
    await client.close();
  }
}

/**
 * Makes the app's user as its route names it, or corrects it. It reads first and sends nothing
 * when all is right, so an alert on user changes stays quiet on a normal upgrade.
 */
export async function provisionManagedAppUser({
  adminUrl,
  appUrl,
}: {
  adminUrl: string;
  appUrl: string;
}): Promise<{ statements: number }> {
  const app = new URL(appUrl);
  const user = decodeURIComponent(app.username);
  const passwordSha256Hex = createHash("sha256")
    .update(decodeURIComponent(app.password))
    .digest("hex");
  const database = app.pathname.replace(/^\//, "");
  const client = createClient({ url: adminUrl });
  try {
    const state = await stateOf({ client, user });
    const statements = managedAppUserStatements({ user, passwordSha256Hex, database, state });
    if (state.hasUser && !(await signsIn({ appUrl }))) {
      statements.push(`ALTER USER ${user} IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`);
    }
    if (statements.length === 0) return { statements: 0 };
    for (const query of statements) await client.command({ query });
    for (let attempt = 1; !(await signsIn({ appUrl })); attempt += 1) {
      if (attempt >= SIGN_IN_ATTEMPTS) {
        throw new Error(`The app's user "${user}" cannot sign in to its managed ClickHouse server`);
      }
      await sleep(SIGN_IN_WAIT_MS);
    }
    logger.info(
      { user, statements: statements.length },
      "Set the rights of the app's own user on a managed ClickHouse",
    );
    return { statements: statements.length };
  } finally {
    await client.close();
  }
}
