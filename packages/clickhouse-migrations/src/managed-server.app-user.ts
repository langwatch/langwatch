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
import { MOVE_NAME_PREFIX } from "@langwatch/clickhouse-client";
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

const AUTHENTICATION_FAILED = "516";
const ACCESS_DENIED = "497";
/** A new user or right reaches every replica within a second or two. */
const REPLICA_WAITS = 20;
const REPLICA_WAIT_MS = 500;
/** Longer than an insert waits in a server's buffer; it is stored with the rights it came with. */
const BUFFERED_INSERTS_MS = 3_000;
/** Each corrects what the one before it brought to light. */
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

/**
 * A name cut short by `*` in what `SHOW GRANTS` answers. `system.grants` lists such a right as one
 * on the plain name, and says otherwise only in later versions of ClickHouse.
 */
const WILDCARD = /[^.\s]\*/;

/**
 * One right as `system.grants` lists it, or a part taken back from a wider one, which is a row of
 * its own; `isRole` where the write role holds it.
 */
interface HeldRight {
  readonly isRole: boolean;
  readonly right: string;
  readonly database: string | null;
  readonly table: string | null;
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
  /** How many passwords sign the user in. */
  readonly signIns: number;
  readonly rights: readonly HeldRight[];
  readonly roles: readonly HeldRole[];
  /** Which holder has a right on every name that starts alike, as `org_*.*`. */
  readonly hasWildcard: { readonly user: boolean; readonly role: boolean };
}

/**
 * What gives one holder its rights on the database and no other, in one statement: a write that
 * runs meanwhile is never without them.
 */
function rightsStatements({
  holder,
  wanted,
  held,
  hasWildcard,
  database,
}: {
  holder: string;
  wanted: readonly string[];
  held: readonly HeldRight[];
  hasWildcard: boolean;
  database: string;
}): string[] {
  const isWanted = (each: HeldRight) =>
    !each.isGrantable &&
    each.database === database &&
    each.table === null &&
    wanted.includes(each.right);
  const isSystemRead = (each: HeldRight) =>
    !each.isGrantable &&
    !each.isRole &&
    each.right === "SELECT" &&
    each.database === "system" &&
    APP_SYSTEM_TABLES.includes(each.table ?? "");
  const isRight =
    !hasWildcard &&
    held.every((each) => isWanted(each) || isSystemRead(each)) &&
    wanted.every((right) => held.some((each) => each.right === right && isWanted(each)));
  if (isRight) return [];
  return [`GRANT ${wanted.join(", ")} ON ${database}.* TO ${holder} WITH REPLACE OPTION`];
}

/** What makes the write role the user's one default role, before any right of its own is taken. */
function writeRoleStatements({
  user,
  role,
  own,
}: {
  user: string;
  role: string;
  own: readonly HeldRole[];
}): string[] {
  const write = own.find(({ name }) => name === role);
  const isOnlyDefault =
    write !== undefined && own.every(({ name, isDefault }) => isDefault === (name === role));
  return [
    ...(write === undefined ? [`GRANT ${role} TO ${user}`] : []),
    ...(write?.isGrantable ? [`REVOKE ADMIN OPTION FOR ${role} FROM ${user}`] : []),
    ...(isOnlyDefault ? [] : [`ALTER USER ${user} DEFAULT ROLE ${role}`]),
  ];
}

/** What gives the app its writes, and what may take a right a running insert came with. */
interface Correction {
  readonly given: readonly string[];
  readonly taken: readonly string[];
}

/**
 * The statements that bring the user to its rights and nothing more; none when all is right. The
 * roles of a move that has not ended stay with the user, since its writes go through them.
 */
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
}): Correction {
  assertAccessIdentifier({ value: user, role: "user" });
  assertAccessIdentifier({ value: database, role: "database" });
  const role = managedAppWriteRoleOf({ user });
  const heldBy = (isRole: boolean) => state.rights.filter((right) => right.isRole === isRole);
  const own = state.roles.filter(({ isRole }) => !isRole);
  const inside = state.roles.filter(({ isRole }) => isRole);
  const given = [
    ...(state.hasUser
      ? []
      : [`CREATE USER ${user} IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`]),
    ...(state.hasRole ? [] : [`CREATE ROLE ${role}`]),
    ...rightsStatements({
      holder: role,
      wanted: MANAGED_APP_WRITE_RIGHTS,
      held: heldBy(true),
      hasWildcard: state.hasWildcard.role,
      database,
    }),
    ...writeRoleStatements({ user, role, own }),
  ];
  const taken = [
    ...rightsStatements({
      holder: user,
      wanted: ["SELECT"],
      held: heldBy(false),
      hasWildcard: state.hasWildcard.user,
      database,
    }),
    ...inside.map(({ name }) => `REVOKE ${quoted(name)} FROM ${role}`),
    ...own
      .filter(({ name }) => name !== role && !name.startsWith(MOVE_NAME_PREFIX))
      .map(({ name }) => `REVOKE ${quoted(name)} FROM ${user}`),
  ];
  // Nothing runs yet as a user that is new.
  return state.hasUser ? { given, taken } : { given: [...given, ...taken], taken: [] };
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
  const [known] = await rows<{ hasUser: boolean; hasRole: boolean; signIns: number }>(
    `SELECT (SELECT count() FROM system.users WHERE name = {user:String}) > 0 AS hasUser,
      (SELECT count() FROM system.roles WHERE name = {role:String}) > 0 AS hasRole,
      (SELECT toUInt32(max(length(auth_type))) FROM system.users WHERE name = {user:String})
        AS signIns`,
  );
  const rights = await rows<HeldRight>(
    `SELECT role_name IS NOT NULL AS isRole, toString(access_type) AS right, database, table,
      grant_option AS isGrantable
      FROM system.grants WHERE user_name = {user:String} OR role_name = {role:String}`,
  );
  const roles = await rows<HeldRole>(
    `SELECT role_name IS NOT NULL AS isRole, granted_role_name AS name,
      granted_role_is_default AS isDefault, with_admin_option AS isGrantable
      FROM system.role_grants WHERE user_name = {user:String} OR role_name = {role:String}
      ORDER BY name`,
  );
  const hasWildcard = async (isThere: boolean | undefined, holder: string) => {
    if (!isThere) return false;
    const result = await client.query({
      query: `SHOW GRANTS FOR ${holder}`,
      format: "JSONCompactEachRow",
    });
    return (await result.json<string[]>()).some(([grant = ""]) => WILDCARD.test(grant));
  };
  return {
    hasUser: Boolean(known?.hasUser),
    hasRole: Boolean(known?.hasRole),
    signIns: known?.signIns ?? 0,
    hasWildcard: {
      user: await hasWildcard(known?.hasUser, user),
      role: await hasWildcard(known?.hasRole, role),
    },
    rights: rights.map((each) => ({
      ...each,
      isRole: Boolean(each.isRole),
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

/** Whether the app's URL signs in; false where the server refuses its password. */
async function signsIn({ appUrl }: { appUrl: string }): Promise<boolean> {
  const client = createClient({ url: appUrl, log: { level: ClickHouseLogLevel.OFF } });
  try {
    const refusal = await refusalOf({ client, query: "SELECT 1" });
    if (refusal === undefined || refusal === AUTHENTICATION_FAILED) return refusal === undefined;
    throw new Error(`The app's user cannot read: code ${refusal}`);
  } finally {
    await client.close();
  }
}

/**
 * Lets the app read the system tables the server refuses it, and answers how many. Its rows need
 * none of them, so one the administrator may not give is named in the log and left out.
 */
async function grantSystemReads({
  client,
  appUrl,
  user,
}: {
  client: ClickHouseClient;
  appUrl: string;
  user: string;
}): Promise<number> {
  const app = createClient({ url: appUrl, log: { level: ClickHouseLogLevel.OFF } });
  const refused: string[] = [];
  let given = 0;
  try {
    for (const table of APP_SYSTEM_TABLES) {
      const read = `SELECT 1 FROM system.${table} LIMIT 0`;
      if ((await refusalOf({ client: app, query: read })) !== ACCESS_DENIED) continue;
      try {
        await client.command({ query: `GRANT SELECT ON system.${table} TO ${user}` });
        given += 1;
      } catch (error) {
        if (!(error instanceof ClickHouseError && error.code === ACCESS_DENIED)) throw error;
        refused.push(table);
      }
    }
  } finally {
    await app.close();
  }
  if (refused.length > 0) {
    logger.warn(
      { user, tables: refused },
      "The administrator of a managed ClickHouse may not let the app read these system tables",
    );
  }
  return given;
}

/**
 * What makes the route's password sign in. The old one stays beside it, since the running app still
 * signs in with that until its restart.
 */
function passwordStatements({
  user,
  passwordSha256Hex,
  isAccepted,
  signIns,
  hasRestarted,
}: {
  user: string;
  passwordSha256Hex: string;
  isAccepted: boolean;
  signIns: number;
  hasRestarted: boolean;
}): string[] {
  const password = `IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`;
  if (!isAccepted) return [`ALTER USER ${user} ADD ${password}`];
  return signIns > 1 && hasRestarted ? [`ALTER USER ${user} ${password}`] : [];
}

/** Sends one correction, and answers what is asked for once every replica has it. */
async function settled({
  client,
  correction,
  correctionNow,
}: {
  client: ClickHouseClient;
  correction: Correction;
  correctionNow: () => Promise<Correction>;
}): Promise<Correction> {
  const { given, taken } = correction;
  for (const query of given) await client.command({ query });
  if (given.length > 0 && taken.length > 0) await sleep(BUFFERED_INSERTS_MS);
  for (const query of taken) await client.command({ query });
  const sent = new Set([...given, ...taken]);
  let next = await correctionNow();
  // A replica the change has not reached asks for the same statements again.
  for (let wait = 1; wait < REPLICA_WAITS; wait += 1) {
    if (![...next.given, ...next.taken].some((query) => sent.has(query))) break;
    await sleep(REPLICA_WAIT_MS);
    next = await correctionNow();
  }
  return next;
}

/**
 * Makes the app's user as its route names it, or corrects it. It reads first and sends nothing
 * when all is right, so an alert on user changes stays quiet on a normal upgrade.
 */
export async function provisionManagedAppUser({
  adminUrl,
  appUrl,
  isRolledOut = false,
}: {
  adminUrl: string;
  appUrl: string;
  /** The app restarted since the last upgrade, so an old password beside the route's may go. */
  isRolledOut?: boolean;
}): Promise<{ statements: number }> {
  const app = new URL(appUrl);
  const user = decodeURIComponent(app.username);
  const passwordSha256Hex = createHash("sha256")
    .update(decodeURIComponent(app.password))
    .digest("hex");
  const database = app.pathname.replace(/^\//, "");
  const client = createClient({ url: adminUrl });
  let hasAdded = false;
  const correctionNow = async (): Promise<Correction> => {
    const state = await stateOf({ client, user });
    const { given, taken } = managedAppUserStatements({ user, passwordSha256Hex, database, state });
    if (!state.hasUser) return { given, taken };
    const isAccepted = await signsIn({ appUrl });
    hasAdded ||= !isAccepted;
    const password = passwordStatements({
      user,
      passwordSha256Hex,
      isAccepted,
      signIns: state.signIns,
      hasRestarted: isRolledOut && !hasAdded,
    });
    return { given, taken: [...taken, ...password] };
  };
  try {
    let correction = await correctionNow();
    let sent = 0;
    for (let round = 1; correction.given.length + correction.taken.length > 0; round += 1) {
      if (round > ROUNDS) {
        throw new Error(
          `The app's user "${user}" of a managed ClickHouse server still lacks or exceeds its rights after ${sent} statements`,
        );
      }
      sent += correction.given.length + correction.taken.length;
      correction = await settled({ client, correction, correctionNow });
    }
    sent += await grantSystemReads({ client, appUrl, user });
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
