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
const ACCESS_DENIED = "497";
/** A new user or right reaches every replica within a second or two. */
const REPLICA_WAITS = 20;
const REPLICA_WAIT_MS = 500;
/** Each corrects what the one before it brought to light, as a table the new user cannot read. */
const ROUNDS = 3;

/** The role that holds the app's write rights. */
export function managedAppWriteRoleOf({ user }: { user: string }): string {
  return `${user}_write`;
}

/**
 * The system tables the app reads that a server may keep behind a right of their own. The app's
 * user is given that right only where the server refuses it without.
 */
const APP_SYSTEM_TABLES: readonly string[] = [
  "disks",
  "mutations",
  "parts",
  "parts_columns",
  "replicas",
  "server_settings",
  "storage_policies",
];

/** A name the server lists, as an identifier in a statement. */
function quoted(name: string): string {
  return `\`${name.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
}

/** One right as `system.grants` lists it; `isRole` where the write role holds it. */
interface HeldRight {
  readonly isRole: boolean;
  readonly right: string;
  readonly database: string | null;
  readonly table: string | null;
  /** A right taken back from a wider one, which `system.grants` lists as a row of its own. */
  readonly isTakenBack: boolean;
  /** Held with the right to give it on. */
  readonly isGrantable: boolean;
}

/** One role held by the user, or by the write role where `isRole`. */
interface HeldRole {
  readonly isRole: boolean;
  readonly name: string;
  readonly isDefault: boolean;
  /** Held with the right to give it on. */
  readonly isGrantable: boolean;
}

/** What the server says of the user and its role now. */
interface ManagedAppUserState {
  readonly hasUser: boolean;
  readonly hasRole: boolean;
  readonly rights: readonly HeldRight[];
  readonly roles: readonly HeldRole[];
}

/** What a right is held on, as a statement names it. */
function scopeOf({ database, table }: HeldRight): string {
  return [database, table].map((name) => (name === null ? "*" : quoted(name))).join(".");
}

/**
 * What gives one holder its rights on the database and takes every other right from it. Taking a
 * wider right takes the wanted one inside it too, so all are then given again.
 */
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
  const isSystemRead = (each: HeldRight) =>
    !each.isRole &&
    each.right === "SELECT" &&
    each.database === "system" &&
    APP_SYSTEM_TABLES.includes(each.table ?? "");
  const given = held.filter((each) => !each.isTakenBack);
  const kept = given.filter((each) => isWanted(each) || isSystemRead(each));
  const extra = given.filter((each) => !kept.includes(each));
  const isHeld = (right: string) =>
    kept.some((each) => each.right === right && isWanted(each)) &&
    !held.some((each) => each.right === right && each.isTakenBack);
  const missing = extra.length > 0 ? wanted : wanted.filter((right) => !isHeld(right));
  return [
    ...kept
      .filter(({ isGrantable }) => isGrantable)
      .map((each) => `REVOKE GRANT OPTION FOR ${each.right} ON ${scopeOf(each)} FROM ${holder}`),
    ...extra.map((each) => `REVOKE ${each.right} ON ${scopeOf(each)} FROM ${holder}`),
    ...(missing.length === 0 ? [] : [`GRANT ${missing.join(", ")} ON ${database}.* TO ${holder}`]),
  ];
}

/**
 * What leaves the write role, with no role inside it, as the user's one default role. A move's
 * roles stay as they are.
 */
function roleStatements({
  user,
  role,
  roles,
}: {
  user: string;
  role: string;
  roles: ManagedAppUserState["roles"];
}): string[] {
  const inside = roles.filter(({ isRole }) => isRole);
  const own = roles.filter(({ isRole }) => !isRole);
  const write = own.find(({ name }) => name === role);
  const isOnlyDefault =
    write !== undefined && own.every(({ name, isDefault }) => isDefault === (name === role));
  return [
    ...inside.map(({ name }) => `REVOKE ${quoted(name)} FROM ${role}`),
    ...own
      .filter(({ name }) => name !== role && !name.startsWith(MOVE_ROLE_PREFIX))
      .map(({ name }) => `REVOKE ${quoted(name)} FROM ${user}`),
    ...(write?.isGrantable ? [`REVOKE ADMIN OPTION FOR ${role} FROM ${user}`] : []),
    ...(write === undefined ? [`GRANT ${role} TO ${user}`] : []),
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
      is_partial_revoke AS isTakenBack, grant_option AS isGrantable
      FROM system.grants WHERE user_name = {user:String} OR role_name = {role:String}`,
  );
  const roles = await rows<HeldRole>(
    `SELECT role_name IS NOT NULL AS isRole, granted_role_name AS name,
      granted_role_is_default AS isDefault, with_admin_option AS isGrantable
      FROM system.role_grants WHERE user_name = {user:String} OR role_name = {role:String}
      ORDER BY name`,
  );
  return {
    hasUser: Boolean(known?.hasUser),
    hasRole: Boolean(known?.hasRole),
    rights: rights.map((each) => ({
      ...each,
      isRole: Boolean(each.isRole),
      isTakenBack: Boolean(each.isTakenBack),
      isGrantable: Boolean(each.isGrantable),
    })),
    roles: roles.map((each) => ({
      name: each.name,
      isRole: Boolean(each.isRole),
      isDefault: Boolean(each.isDefault),
      isGrantable: Boolean(each.isGrantable),
    })),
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

/** The code a server refuses one read with; undefined where it answers. */
async function refusalOf({
  client,
  query,
}: {
  client: ClickHouseClient;
  query: string;
}): Promise<string | undefined> {
  try {
    await (await client.query({ query, format: "JSONEachRow" })).json();
    return undefined;
  } catch (error) {
    if (error instanceof ClickHouseError) return error.code;
    throw error;
  }
}

/** Whether the app's URL signs in, and the system tables the server then refuses it. */
async function appAccessOf({
  appUrl,
}: {
  appUrl: string;
}): Promise<{ signsIn: boolean; unreadable: readonly string[] }> {
  const client = createClient({ url: appUrl, log: { level: ClickHouseLogLevel.OFF } });
  try {
    const refusal = await refusalOf({ client, query: "SELECT 1" });
    if (refusal === AUTHENTICATION_FAILED) return { signsIn: false, unreadable: [] };
    if (refusal !== undefined) throw new Error(`The app's user cannot read: code ${refusal}`);
    const unreadable: string[] = [];
    for (const table of APP_SYSTEM_TABLES) {
      const query = `SELECT 1 FROM system.${table} LIMIT 0`;
      if ((await refusalOf({ client, query })) === ACCESS_DENIED) unreadable.push(table);
    }
    return { signsIn: true, unreadable };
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
  const statementsNow = async (): Promise<string[]> => {
    const state = await stateOf({ client, user });
    const statements = managedAppUserStatements({ user, passwordSha256Hex, database, state });
    if (!state.hasUser) return statements;
    const { signsIn, unreadable } = await appAccessOf({ appUrl });
    if (!signsIn) {
      statements.push(`ALTER USER ${user} IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`);
    }
    return [
      ...statements,
      ...unreadable.map((table) => `GRANT SELECT ON system.${table} TO ${user}`),
    ];
  };
  try {
    let left = await statementsNow();
    let sent = 0;
    for (let round = 1; left.length > 0; round += 1) {
      if (round > ROUNDS) {
        throw new Error(
          `The app's user "${user}" of a managed ClickHouse server still lacks or exceeds its rights after ${sent} statements`,
        );
      }
      const sending = left;
      for (const query of sending) await client.command({ query });
      sent += sending.length;
      left = await statementsNow();
      // A replica the change has not reached asks for the same statements again.
      for (let wait = 1; wait < REPLICA_WAITS && left.some((q) => sending.includes(q)); wait += 1) {
        await sleep(REPLICA_WAIT_MS);
        left = await statementsNow();
      }
    }
    if (sent > 0) {
      logger.info(
        { user, statements: sent },
        "Set the rights of the app's own user on a managed ClickHouse",
      );
    }
    return { statements: sent };
  } finally {
    await client.close();
  }
}
