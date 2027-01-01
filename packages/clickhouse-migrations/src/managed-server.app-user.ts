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
import { type BusyWait, busyRetryingClient } from "./busy-retry.ts";
import {
  ACCESS_DENIED,
  isAccessDenied,
  readsDatabaseByWildcard,
  takeOneByOne,
} from "./managed-server.app-grants.ts";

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
  /** Whether the user's read of its database is inside such a right. */
  readonly isReadByWildcard: boolean;
}

/** The system tables the user reads by the rights it has, a wider one included. */
function systemReadsOf(held: readonly HeldRight[]): string[] {
  const reads = held.filter(
    ({ right, database }) =>
      ["SELECT", "ALL"].includes(right) && (database === null || database === "system"),
  );
  return APP_SYSTEM_TABLES.filter((name) =>
    reads.some(({ table }) => table === null || table === name),
  );
}

/** One holder of rights on the database, the user or its role, and what it should hold. */
interface Holder {
  readonly name: string;
  readonly isRole: boolean;
  readonly wanted: readonly string[];
  readonly held: readonly HeldRight[];
  readonly hasWildcard: boolean;
  /** Rights on the database held inside a wildcard one, which `system.grants` does not tell. */
  readonly inWildcard: readonly string[];
}

/** What gives a holder the rights on the database it has neither there nor on every database. */
function missingRightsOf({
  holder: { name, wanted, held, inWildcard },
  database,
}: {
  holder: Holder;
  database: string;
}): string[] {
  const isHeld = (right: string) =>
    inWildcard.includes(right) ||
    held.some(
      (each) =>
        [right, "ALL"].includes(each.right) &&
        [database, null].includes(each.database) &&
        each.table === null,
    );
  const missing = wanted.filter((right) => !isHeld(right));
  return missing.length === 0 ? [] : [`GRANT ${missing.join(", ")} ON ${database}.* TO ${name}`];
}

/**
 * What takes every other right from a holder, in one statement: a write or a read of a system
 * table that runs meanwhile is never without its own.
 */
function excessRightsOf({
  holder: { name, isRole, wanted, held, hasWildcard },
  database,
  reads,
}: {
  holder: Holder;
  database: string;
  /** The system tables this run let the user read. */
  reads: ReadonlySet<string>;
}): Taking[] {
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
  const isRight = !hasWildcard && held.every((each) => isWanted(each) || isSystemRead(each));
  if (isRight) return [];
  const system = isRole ? [] : new Set([...systemReadsOf(held), ...reads]);
  const rights = [
    `${wanted.join(", ")} ON ${database}.*`,
    ...[...system].map((table) => `SELECT ON system.${table}`),
  ];
  const query = `GRANT ${rights.join(", ")} TO ${name} WITH REPLACE OPTION`;
  return [{ query, replaces: { name, isRole, wanted } }];
}

/**
 * What makes the write role a default role of the user. The roles it signs in with now stay so
 * until they are taken: they may hold the only reads the user has.
 */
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
  const others = own.filter(({ name, isDefault }) => isDefault && name !== role);
  const defaults = [role, ...others.map(({ name }) => quoted(name))];
  return [
    ...(write === undefined ? [`GRANT ${role} TO ${user}`] : []),
    ...(write?.isDefault ? [] : [`ALTER USER ${user} DEFAULT ROLE ${defaults.join(", ")}`]),
  ];
}

/** A statement that takes rights; `replaces` where it gives a holder all it should have again. */
interface Taking {
  readonly query: string;
  /** The inserts that came with what it takes are stored before the next statement is sent. */
  readonly isWaitedFor?: boolean;
  readonly replaces?: Pick<Holder, "name" | "isRole" | "wanted">;
}

/**
 * What takes the user's other roles. A server refuses a buffered insert that came with a role the
 * user no longer has, so the user first stops signing in with them.
 */
function otherRolesTaken({
  user,
  role,
  others,
}: {
  user: string;
  role: string;
  others: readonly HeldRole[];
}): Taking[] {
  const signsIn = others.some(({ isDefault }) => isDefault);
  return [
    ...(signsIn ? [{ query: `ALTER USER ${user} DEFAULT ROLE ${role}`, isWaitedFor: true }] : []),
    ...others.map(({ name }) => ({ query: `REVOKE ${quoted(name)} FROM ${user}` })),
  ];
}

/** What takes the right to give the write role on, and the roles inside it. */
function writeRoleNarrowed({
  user,
  role,
  roles,
}: {
  user: string;
  role: string;
  roles: readonly HeldRole[];
}): Taking[] {
  const isGivenOn = roles.some((held) => !held.isRole && held.name === role && held.isGrantable);
  return [
    ...(isGivenOn ? [{ query: `REVOKE ADMIN OPTION FOR ${role} FROM ${user}` }] : []),
    ...roles
      .filter(({ isRole }) => isRole)
      .map(({ name }) => ({ query: `REVOKE ${quoted(name)} FROM ${role}` })),
  ];
}

/** What only gives, and what may take a right that a running statement came with. */
interface Correction {
  readonly given: readonly string[];
  /** The system tables the user reads by a role that is taken, or may be. */
  readonly reads: readonly string[];
  readonly taken: readonly Taking[];
}

/** What one run did that the server's own lists do not tell yet, or never will. */
interface Progress {
  readonly reads: Set<string>;
  /** Whose rights were taken one at a time, and the reads that stayed. */
  readonly left: Map<string, readonly string[]>;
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
  progress,
}: {
  user: string;
  passwordSha256Hex: string;
  database: string;
  state: ManagedAppUserState;
  progress: Progress;
}): Correction {
  assertAccessIdentifier({ value: user, role: "user" });
  assertAccessIdentifier({ value: database, role: "database" });
  const role = managedAppWriteRoleOf({ user });
  const holderOf = (isRole: boolean): Holder => ({
    name: isRole ? role : user,
    isRole,
    wanted: isRole ? MANAGED_APP_WRITE_RIGHTS : ["SELECT"],
    held: state.rights.filter((right) => right.isRole === isRole),
    hasWildcard: isRole ? state.hasWildcard.role : state.hasWildcard.user,
    inWildcard: !isRole && state.isReadByWildcard ? ["SELECT"] : [],
  });
  const holders = [holderOf(true), holderOf(false)];
  const own = state.roles.filter(({ isRole }) => !isRole);
  const inside = state.roles.filter(({ isRole }) => isRole);
  const given = [
    ...(state.hasUser
      ? []
      : [`CREATE USER ${user} IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`]),
    ...(state.hasRole ? [] : [`CREATE ROLE ${role}`]),
    ...holders.flatMap((holder) => missingRightsOf({ holder, database })),
    ...writeRoleStatements({ user, role, own }),
  ];
  const others = own.filter(({ name }) => name !== role && !name.startsWith(MOVE_NAME_PREFIX));
  const taken: Taking[] = [
    ...holders
      .filter(({ name }) => !progress.left.has(name))
      .flatMap((holder) => excessRightsOf({ holder, database, reads: progress.reads })),
    ...writeRoleNarrowed({ user, role, roles: state.roles }),
    ...otherRolesTaken({ user, role, others }),
  ];
  const [writes, reads] = holders.map(({ held }) => held);
  const readsByRole =
    others.length + inside.length > 0 ||
    writes?.some(({ right }) => ["SELECT", "ALL"].includes(right));
  const known = new Set([...systemReadsOf(reads ?? []), ...progress.reads]);
  return {
    given,
    reads: readsByRole ? APP_SYSTEM_TABLES.filter((table) => !known.has(table)) : [],
    taken,
  };
}

async function stateOf({
  client,
  user,
  database,
}: {
  client: Pick<ClickHouseClient, "query">;
  user: string;
  database: string;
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
  const wildcardsOf = async (isThere: boolean | undefined, holder: string) => {
    if (!isThere) return [];
    const result = await client.query({
      query: `SHOW GRANTS FOR ${holder}`,
      format: "JSONCompactEachRow",
    });
    return (await result.json<string[]>()).flat().filter((grant) => WILDCARD.test(grant));
  };
  const ofUser = await wildcardsOf(known?.hasUser, user);
  const ofRole = await wildcardsOf(known?.hasRole, role);
  return {
    hasUser: Boolean(known?.hasUser),
    hasRole: Boolean(known?.hasRole),
    signIns: known?.signIns ?? 0,
    hasWildcard: { user: ofUser.length > 0, role: ofRole.length > 0 },
    isReadByWildcard: readsDatabaseByWildcard({ grants: ofUser, database }),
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

/** One server that does not answer holds up the start of a worker for no longer than this. */
const WORKER_ASKS_WITHIN_MS = 5_000;
/** The upgrade that runs alone waits for a server that is slow, such as one that wakes up. */
const UPGRADE_ASKS_WITHIN_MS = 30_000;

/** The managed endpoints whose sign-in cannot change the schema; one that is down is not told. */
export async function managedServersWithoutAdministrator<
  Endpoint extends { readonly url: string; readonly adminVariable?: string },
>({
  endpoints,
  withinMs = WORKER_ASKS_WITHIN_MS,
}: {
  endpoints: readonly Endpoint[];
  withinMs?: number;
}): Promise<Endpoint[]> {
  const found = await Promise.all(
    endpoints.map(async (endpoint) =>
      endpoint.adminVariable === undefined || (await createsTables({ url: endpoint.url, withinMs }))
        ? []
        : [endpoint],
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
  isWorker = false,
}: {
  endpoints: readonly { readonly url: string; readonly adminVariable?: string }[];
  /** A worker's start waits for the answer, and the next upgrade asks again. */
  isWorker?: boolean;
}): Promise<void> {
  const withinMs = isWorker ? WORKER_ASKS_WITHIN_MS : UPGRADE_ASKS_WITHIN_MS;
  const missing = await managedServersWithoutAdministrator({ endpoints, withinMs });
  const variables = missing.flatMap(({ adminVariable }) => adminVariable ?? []);
  if (variables.length > 0) throw new AdministratorMissingError({ variables });
}

async function createsTables({
  url,
  withinMs,
}: {
  url: string;
  withinMs: number;
}): Promise<boolean> {
  const database = new URL(url).pathname.replace(/^\//, "") || "default";
  assertAccessIdentifier({ value: database, role: "database" });
  const client = createClient({
    url,
    request_timeout: withinMs,
    log: { level: ClickHouseLogLevel.OFF },
  });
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

/** Gives the user one read of a system table; false where the administrator may not give it. */
async function givesSystemRead({
  client,
  table,
  user,
}: {
  client: ClickHouseClient;
  table: string;
  user: string;
}): Promise<boolean> {
  try {
    await client.command({ query: `GRANT SELECT ON system.${table} TO ${user}` });
    return true;
  } catch (error) {
    if (!isAccessDenied(error)) throw error;
    return false;
  }
}

/** The app's own way into the server, and how long it waits there for a query slot. */
interface AppConnection {
  readonly appUrl: string;
  readonly busy: BusyWait;
}

function connectAsApp({ appUrl, busy }: AppConnection): ClickHouseClient {
  const client = createClient({ url: appUrl, log: { level: ClickHouseLogLevel.OFF } });
  return busyRetryingClient({ client, ...busy });
}

/** Whether the app's URL signs in; false only where the server refuses its password. */
async function signsIn({ appUrl, busy }: AppConnection): Promise<boolean> {
  const client = connectAsApp({ appUrl, busy });
  try {
    return (await refusalOf({ client, query: "SELECT 1" })) !== AUTHENTICATION_FAILED;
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
  busy,
  user,
}: AppConnection & {
  client: ClickHouseClient;
  user: string;
}): Promise<number> {
  const app = connectAsApp({ appUrl, busy });
  const refused: string[] = [];
  let given = 0;
  try {
    for (const table of APP_SYSTEM_TABLES) {
      const read = `SELECT 1 FROM system.${table} LIMIT 0`;
      if ((await refusalOf({ client: app, query: read })) !== ACCESS_DENIED) continue;
      if (await givesSystemRead({ client, table, user })) given += 1;
      else refused.push(table);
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

/** One run over one user of one server. */
interface Run {
  readonly client: ClickHouseClient;
  readonly user: string;
  readonly database: string;
  readonly progress: Progress;
  readonly correctionNow: () => Promise<Correction>;
}

/**
 * Sends one statement that takes, and answers how many went through. Where the administrator
 * lacks one right the statement is about, each other right is taken by itself.
 */
async function take({
  run: { client, database, progress },
  taking: { query, replaces },
}: {
  run: Run;
  taking: Taking;
}): Promise<number> {
  try {
    await client.command({ query });
    return 1;
  } catch (refusal) {
    if (replaces === undefined || !isAccessDenied(refusal)) throw refusal;
    const { sent, left } = await takeOneByOne({
      client,
      holder: replaces,
      database,
      systemTables: APP_SYSTEM_TABLES,
      refusal,
    });
    progress.left.set(replaces.name, left);
    return sent;
  }
}

/** Gives what is missing, and answers how many statements that took. */
async function give({
  run: { client, user, progress },
  correction: { given, reads },
}: {
  run: Run;
  correction: Correction;
}): Promise<number> {
  for (const query of given) await client.command({ query });
  let sent = given.length;
  for (const table of reads) {
    if (!(await givesSystemRead({ client, table, user }))) continue;
    progress.reads.add(table);
    sent += 1;
  }
  return sent;
}

/** Sends one correction, and answers what is asked for once every replica has it. */
async function settled({
  run,
  correction,
}: {
  run: Run;
  correction: Correction;
}): Promise<{ sent: number; next: Correction }> {
  const { correctionNow, progress } = run;
  let sent = await give({ run, correction });
  if (sent > 0 && correction.taken.length > 0) await sleep(BUFFERED_INSERTS_MS);
  // The statement that replaces the user's rights has to name the reads that were just given.
  const { taken } = progress.reads.size > 0 ? await correctionNow() : correction;
  for (const taking of taken) {
    sent += await take({ run, taking });
    if (taking.isWaitedFor) await sleep(BUFFERED_INSERTS_MS);
  }
  const queries = new Set([...correction.given, ...taken.map(({ query }) => query)]);
  const isAskedAgain = (asked: Correction) =>
    [...asked.given, ...asked.taken.map(({ query }) => query)].some((query) => queries.has(query));
  let next = await correctionNow();
  // A replica the change has not reached asks for the same statements again.
  for (let wait = 1; wait < REPLICA_WAITS && isAskedAgain(next); wait += 1) {
    await sleep(REPLICA_WAIT_MS);
    next = await correctionNow();
  }
  return { sent, next };
}

/** Names the reads left in place: wide ones, and those the administrator may not take. */
function warnOfReadsLeft({ user, left }: { user: string; left: Progress["left"] }): void {
  const reads = [...left.values()].flat();
  if (reads.length === 0) return;
  logger.warn(
    { user, reads },
    "The app's user on a managed ClickHouse has more reads than it needs; they were left in place, and an administrator can revoke them",
  );
}

/**
 * Makes the app's user as its route names it, or corrects it. It reads first and sends nothing
 * when all is right, so an alert on user changes stays quiet on a normal upgrade. It adds the
 * route's password and takes none away, since it cannot tell which one the running app uses.
 */
export async function provisionManagedAppUser({
  adminUrl,
  appUrl,
  busy = {},
}: {
  adminUrl: string;
  appUrl: string;
  /** How long each statement is sent again to a server with every query slot taken. */
  busy?: BusyWait;
}): Promise<{ statements: number }> {
  const app = new URL(appUrl);
  const user = decodeURIComponent(app.username);
  const passwordSha256Hex = createHash("sha256")
    .update(decodeURIComponent(app.password))
    .digest("hex");
  const database = app.pathname.replace(/^\//, "");
  const client = busyRetryingClient({ client: createClient({ url: adminUrl }), ...busy });
  const progress: Progress = { reads: new Set(), left: new Map() };
  let signIns = 0;
  const correctionNow = async (): Promise<Correction> => {
    const state = await stateOf({ client, user, database });
    const route = { user, passwordSha256Hex, database };
    const correction = managedAppUserStatements({ ...route, state, progress });
    signIns = state.signIns;
    if (!state.hasUser || (await signsIn({ appUrl, busy }))) return correction;
    const password = `ALTER USER ${user} ADD IDENTIFIED WITH sha256_hash BY '${passwordSha256Hex}'`;
    return { ...correction, given: [...correction.given, password] };
  };
  const run: Run = { client, user, database, progress, correctionNow };
  try {
    let correction = await correctionNow();
    let sent = 0;
    for (let round = 1; correction.given.length + correction.taken.length > 0; round += 1) {
      if (round > ROUNDS) {
        throw new Error(
          `The app's user "${user}" of a managed ClickHouse server still lacks or exceeds its rights after ${sent} statements`,
        );
      }
      const done = await settled({ run, correction });
      sent += done.sent;
      correction = done.next;
    }
    sent += await grantSystemReads({ client, appUrl, busy, user });
    warnOfReadsLeft({ user, left: progress.left });
    if (sent > 0) {
      logger.info(
        { user, statements: sent },
        "Set the rights of the app's own user on a managed ClickHouse",
      );
    }
    if (signIns > 1) {
      logger.warn(
        { user, passwords: signIns },
        `More than one password signs in as the app's user of a managed ClickHouse. Once every process runs with the route's, keep that one alone: ALTER USER ${user} IDENTIFIED BY '<the route's password>'`,
      );
    }
    return { statements: sent };
  } finally {
    await client.close();
  }
}
