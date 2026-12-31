/**
 * One organization with two servers and the driver that moves it between them. Two migrated
 * databases on one native server play the two servers; the move's record is kept in memory.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { type Instant, nowInstant } from "@langwatch/time";

import type { ServerMemoryGate } from "../../organization-copy.memory.ts";
import { rowsOf } from "../../organization-copy.replicas.ts";
import { ClickHouseOrganizationCopy } from "../../organization-copy.ts";
import { OrganizationMoveContents } from "../../organization-move.contents.ts";
import { AliasFence } from "../../organization-move.fence.ts";
import { OrganizationMoveServer } from "../../organization-move.server.ts";
import {
  type Follower,
  type MoveCopy,
  type MoveCopyRequest,
  type MoveDirection,
  type MoveLedger,
  type MoveRecord,
  type MoveStep,
  type MoveTiming,
  OrganizationMove,
} from "../../organization-move.ts";
import { startMigratedTestClickHouses } from "../../testing/migrated-test-clickhouse.ts";
import { nativeAddressOf } from "./native-address.ts";

/** Where the suites that drive a move can run. */
export const HAS_CLICKHOUSE = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);

const LABEL = "acme";
const TENANTS = ["org_acme", "project_a"];

/**
 * What the suites write to. A move works on every table of a database, so a suite about its steps
 * opens these few of the schema's 70, and ends in about half the time.
 */
export const USED_TABLES: readonly string[] = [
  "evaluation_runs",
  "evaluation_runs_by_trace_id_index",
  "evaluation_runs_id_index",
  "event_log",
  "event_log_id_index",
  "gateway_budget_ledger_events",
  "gateway_budget_ledger_events_id_index",
  "gateway_budget_scope_totals",
  "gateway_spend",
  "gateway_spend_id_index",
  "goose_db_version",
  "stored_spans",
  "stored_spans_id_index",
  "trace_analytics_rollup",
  "trace_evaluation_analytics",
  "trace_summaries",
  "trace_summaries_id_index",
];

/** The move's record. Every process follows each change at once, but for the ones in `behind`. */
export class MemoryLedger implements MoveLedger {
  behind: readonly Follower[] = [];
  private record: MoveRecord = {
    number: 0,
    phase: "open",
    writeDatabase: null,
    writeRole: null,
    direction: null,
    recordedLabel: null,
    copiedSince: null,
    switchedAt: null,
    note: null,
  };

  private change(next: Partial<MoveRecord>): number {
    this.record = { ...this.record, ...next, number: this.record.number + 1 };
    return this.record.number;
  }

  read = async () => this.record;
  now = async () => nowInstant();
  prepare: MoveLedger["prepare"] = async ({ direction, way }) =>
    this.change({ direction, writeDatabase: way.writeDatabase, writeRole: way.writeRole });
  recordCopied: MoveLedger["recordCopied"] = async ({ direction, since }) => {
    this.record = { ...this.record, direction, copiedSince: since, switchedAt: null };
  };
  hold: MoveLedger["hold"] = async () => this.change({ phase: "held" });
  renew: MoveLedger["renew"] = async () => undefined;
  flip: MoveLedger["flip"] = async ({ label }) => {
    this.change({
      phase: "open",
      writeDatabase: null,
      recordedLabel: label,
      copiedSince: null,
      switchedAt: nowInstant(),
    });
    return { heldForMs: 1, notFollowing: [] };
  };
  undo: MoveLedger["undo"] = async ({ note }) => {
    this.change({ phase: "open", writeDatabase: null, writeRole: null, note });
    return true;
  };
  followers: MoveLedger["followers"] = async () => this.behind;
}

/** A table of the schema and its columns, each a name and a type. */
interface WrittenTable {
  readonly name: string;
  readonly columns: readonly (readonly [string, string])[];
}

/** A random value, but for the tenant, a sign, and times: a row past its retention is dropped. */
function madeUpValue({
  name,
  type,
  at,
  tenant,
  random,
}: Record<"name" | "type" | "tenant" | "random", string> & { at: number }): string {
  if (name === "TenantId") return `'${tenant}'`;
  if (name === "Sign") return "1";
  if (/^(Nullable\()?Date/.test(type)) return `fromUnixTimestamp64Milli(${at}, 'UTC')`;
  if (/(Timestamp|At|Ms)$/.test(name) && /^U?Int64$/.test(type)) return `${at}`;
  // The arrays of one nested column have one length.
  return name.includes(".") ? `arrayResize(${random}, 2)` : random;
}

interface DriverOptions {
  readonly direction: MoveDirection;
  readonly afterStep?: ((step: MoveStep) => Promise<void>) | undefined;
  readonly timing?: Partial<MoveTiming>;
  /** When a full copy began that did not end. */
  readonly copyBeganAt?: Instant;
  /** Aborted once the upgrade lease is lost. */
  readonly signal?: AbortSignal;
  /** How the organization's own server is reached, where not as its administrator. */
  readonly ownAs?: ClickHouseClient;
  readonly memory?: Pick<ServerMemoryGate, "assertReadable" | "untilRoom">;
  /** Whether the server that is left sends its rows, instead of the other one reading them. */
  readonly push?: boolean;
  /** Changes how the servers are compared. */
  readonly onContents?: (contents: OrganizationMoveContents) => void;
  /** Changes what the server that is left answers. */
  readonly onSource?: (source: OrganizationMoveServer) => void;
  /** Changes the copy a step runs. */
  readonly copyOf?: (input: { request: MoveCopyRequest; copy: MoveCopy }) => MoveCopy;
}

export class MoveHarness {
  readonly ledger = new MemoryLedger();
  /** Every line the drivers said. */
  readonly said: string[] = [];
  /** The organization and its projects, as Postgres has them. */
  readonly tenants = [...TENANTS];
  private readonly guests: { readonly user: string; readonly client: ClickHouseClient }[] = [];
  private readonly listeners = new Set<(line: string) => void>();

  private constructor(
    readonly shared: ClickHouseClient,
    readonly own: ClickHouseClient,
    private readonly admin: ClickHouseClient,
    private readonly databases: { readonly shared: string; readonly own: string },
    /** The server without a user, a password or a database. */
    private readonly address: string,
    private readonly access: { address: string; secure: boolean; user: string; password: string },
  ) {}

  /**
   * `memoryMib` is what each statement of a driver, of `shared` and of `own` may take,
   * `requestTimeoutMs` how long one may run where the client's default 30 seconds is too short.
   * `tables` is `USED_TABLES`, or `"all"` for a suite that proves something of the whole schema.
   */
  static async open({
    memoryMib,
    requestTimeoutMs,
    tables = USED_TABLES,
  }: {
    memoryMib?: number;
    requestTimeoutMs?: number;
    tables?: readonly string[] | "all";
  } = {}): Promise<MoveHarness> {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const [shared, own] = await startMigratedTestClickHouses({
      suite: "organization-move",
      names: [`shared_${run}`, `own_${run}`],
      tables: tables === "all" ? undefined : tables,
      environment: process.env,
    });
    if (!shared || !own) throw new Error("No migrated test databases");
    const server = new URL(shared.url);
    server.pathname = "/";
    const admin = createClient({ url: server.toString() });
    // A server counts what its allocator still keeps of earlier suites as used.
    await admin.command({ query: "SYSTEM JEMALLOC PURGE" });
    const access = {
      address: await nativeAddressOf(admin),
      secure: false,
      user: decodeURIComponent(server.username) || "default",
      password: decodeURIComponent(server.password),
    };
    const settings =
      memoryMib === undefined
        ? {}
        : { max_memory_usage: String(memoryMib * 1_048_576), max_threads: 2 };
    const clientOf = (url: string) =>
      createClient({
        url,
        clickhouse_settings: settings,
        ...(requestTimeoutMs === undefined ? {} : { request_timeout: requestTimeoutMs }),
      });
    const clients = [clientOf(shared.url), clientOf(own.url)] as const;
    const databases = { shared: shared.database, own: own.database };
    return new MoveHarness(...clients, admin, databases, server.origin, access);
  }

  async close(): Promise<void> {
    const left = await this.moveDatabases();
    for (const database of [...left, ...Object.values(this.databases)]) {
      await this.admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
    for (const { user, client } of this.guests) {
      await client.close();
      await this.admin.command({ query: `DROP USER IF EXISTS ${user}` });
    }
    await Promise.all([this.shared.close(), this.own.close(), this.admin.close()]);
  }

  /** Each table of an organization that no view fills, with the columns an insert may name. */
  async tablesTheAppWrites(): Promise<WrittenTable[]> {
    return rowsOf<WrittenTable>({
      client: this.shared,
      query: `SELECT table AS name, groupArray((c.name, c.type)) AS columns FROM system.columns AS c
        WHERE database = currentDatabase() AND default_kind IN ('', 'DEFAULT')
          AND table NOT IN (
            SELECT arrayJoin([name, extract(create_table_query, ' TO [^ ]+[.]([a-z_0-9]+)')])
            FROM system.tables WHERE database = currentDatabase() AND engine = 'MaterializedView')
        GROUP BY table HAVING has(groupArray(c.name), 'TenantId') ORDER BY table`,
      params: {},
    });
  }

  /** An insert of one made-up row with a value in every column, the same for each tenant. */
  madeUpInsertOf({ table: { columns } }: { table: WrittenTable }) {
    const at = nowInstant().subtract({ hours: 1 }).epochMilliseconds;
    const names = columns.map(([name]) => `\`${name}\``).join(", ");
    const values = (tenant: string) =>
      columns.map(([name, type], index) =>
        madeUpValue({ name, type, at, tenant, random: `c${index}` }),
      );
    return ({ into, tenant }: { into: string; tenant: string }) => ({
      query: `INSERT INTO ${into} (${names})
        SELECT ${values(tenant).join(", ")} FROM (SELECT * FROM generateRandom({structure:String}, 1, 8, 2) LIMIT 1)`,
      query_params: { structure: columns.map(([, type], index) => `c${index} ${type}`).join(", ") },
    });
  }

  /** What each table holds for a tenant, in every column but the tenant's own. */
  async everyRowOf({ tenant }: { tenant: string }): Promise<Record<string, unknown[]>> {
    const tables = await rowsOf<{ name: string }>({
      client: this.shared,
      query: `SELECT DISTINCT table AS name FROM system.columns AS c
        WHERE database = currentDatabase() AND c.name = 'TenantId' AND NOT endsWith(table, '_mv')`,
      params: {},
    });
    const held: [string, unknown[]][] = [];
    for (const { name } of tables) {
      const rows = await rowsOf<unknown>({
        client: this.shared,
        query: `SELECT * EXCEPT (TenantId) FROM ${name} WHERE TenantId = {tenant:String}
          SETTINGS asterisk_include_materialized_columns = 1`,
        params: { tenant },
      });
      if (rows.length > 0) held.push([name, rows]);
    }
    return Object.fromEntries(held);
  }

  /** The databases of aliases of this run's moves that are still on the server. */
  async moveDatabases(): Promise<string[]> {
    const rows = await rowsOf<{ name: string }>({
      client: this.admin,
      query: "SELECT name FROM system.databases WHERE startsWith(name, {prefix:String})",
      params: { prefix: `langwatch_move_${this.label()}_` },
    });
    return rows.map(({ name }) => name);
  }

  /** A trace of two hours ago unless told otherwise, as the app inserts it. */
  async add({
    into,
    trace,
    tenant = "project_a",
    hoursAgo = 2,
  }: {
    into: ClickHouseClient;
    trace: string;
    tenant?: string;
    hoursAgo?: number;
  }): Promise<void> {
    await into.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', at, at, at FROM (SELECT now64(3) - toIntervalHour(${hoursAgo}) AS at)`,
    });
  }

  /** A delete as the app sends it, which is a statement on the live table. */
  async remove({ from, trace }: { from: ClickHouseClient; trace: string }): Promise<void> {
    await from.command({
      query: `ALTER TABLE trace_summaries DELETE WHERE TenantId = 'project_a' AND TraceId = '${trace}'`,
    });
  }

  /** The traces as a read counts them: a copy may store a row twice until a merge joins the two. */
  async tracesOn(client: ClickHouseClient): Promise<string[]> {
    const rows = await rowsOf<{ trace: string }>({
      client,
      query: "SELECT TraceId AS trace FROM trace_summaries FINAL ORDER BY trace",
      params: {},
    });
    return rows.map(({ trace }) => trace);
  }

  /** An administrator of the organization's own database who may not read one system table. */
  async administratorWithout({ table }: { table: string }): Promise<ClickHouseClient> {
    const user = `test_move_guest_${this.label()}`;
    const password = crypto.randomUUID();
    for (const query of [
      `CREATE USER ${user} IDENTIFIED BY '${password}'`,
      `GRANT SELECT, INSERT, ALTER, CREATE, DROP, SYSTEM ON ${this.databases.own}.* TO ${user}`,
      `GRANT SELECT ON system.* TO ${user}`,
      `REVOKE SELECT ON ${table} FROM ${user}`,
    ]) {
      await this.admin.command({ query });
    }
    const url = new URL(this.address);
    url.pathname = this.databases.own;
    const client = createClient({ url: url.toString(), username: user, password });
    this.guests.push({ user, client });
    return client;
  }

  /** The server for a client that signs in as another user. */
  ownAddress(): string {
    return this.address;
  }

  server(which: "shared" | "own", as = this[which]): Promise<OrganizationMoveServer> {
    return OrganizationMoveServer.open({
      client: as,
      database: this.databases[which],
      cluster: undefined,
    });
  }

  fenceOf(server: OrganizationMoveServer): AliasFence {
    return AliasFence.create({ server, label: this.label() });
  }

  /** A new run of the driver over the record earlier runs left. */
  async driver({
    direction,
    afterStep,
    timing,
    copyBeganAt,
    signal,
    ownAs = this.own,
    memory,
    push = false,
    onContents,
    onSource,
    copyOf = ({ copy }) => copy,
  }: DriverOptions): Promise<OrganizationMove> {
    const [shared, own] = [await this.server("shared"), await this.server("own", ownAs)];
    const [source, target] = direction === "out" ? [shared, own] : [own, shared];
    const contents = await OrganizationMoveContents.open({
      source,
      target,
      settings: {},
      tablesAtOnce: 8,
    });
    onContents?.(contents);
    onSource?.(source);
    return OrganizationMove.create({
      ledger: this.ledger,
      direction,
      label: LABEL,
      tenantIds: async () => [...this.tenants],
      source,
      target,
      fences: { source: this.fenceOf(source), target: this.fenceOf(target) },
      contents,
      copyOf: (request) =>
        copyOf({ request, copy: this.copyBetween({ source, target, request, memory, push }) }),
      ...(memory === undefined ? {} : { memory }),
      say: (line) => {
        this.said.push(line);
        for (const heard of this.listeners) heard(line);
      },
      timing: { watchLateMs: 0, ...timing },
      copyBeganAt,
      signal,
      ...(afterStep === undefined ? {} : { afterStep }),
    });
  }

  /** One step of a move out by itself. `keysAtOnce` is how many keys its joins hold at once. */
  async copyOut({
    request,
    keysAtOnce,
    push = false,
  }: {
    request: Omit<MoveCopyRequest, "tenantIds">;
    keysAtOnce?: number;
    push?: boolean;
  }): Promise<ClickHouseOrganizationCopy> {
    return this.copyBetween({
      source: await this.server("shared"),
      target: await this.server("own"),
      request: { ...request, tenantIds: this.tenants },
      memory: undefined,
      push,
      keysAtOnce,
    });
  }

  /** Settles when a driver says a line like this. */
  saidThat(pattern: RegExp): Promise<void> {
    return new Promise((resolve) => {
      this.listeners.add((line) => pattern.test(line) && resolve());
    });
  }

  /** Runs a driver that dies after a step: it does nothing more, and undoes nothing. */
  async dieAfter({ direction, step }: { direction: MoveDirection; step: MoveStep }): Promise<void> {
    let isReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (isReached = resolve));
    const driver = await this.driver({
      direction,
      afterStep: (ended) => {
        if (ended !== step) return Promise.resolve();
        isReached();
        return new Promise(() => undefined);
      },
    });
    await Promise.race([reached, driver.run()]);
  }

  /** The label of the fences, which no other run on this server has. */
  private label(): string {
    return this.databases.shared.replace("test_organization_move_shared_", "");
  }

  private copyBetween({
    source,
    target,
    request: { kind, tenantIds, window, only, written, later, replaced, again, limit, signal },
    memory,
    push,
    keysAtOnce,
  }: {
    source: OrganizationMoveServer;
    target: OrganizationMoveServer;
    request: MoveCopyRequest;
    memory: DriverOptions["memory"];
    push: boolean;
    keysAtOnce?: number | undefined;
  }): ClickHouseOrganizationCopy {
    return ClickHouseOrganizationCopy.create({
      source: source.client,
      target: target.client,
      sourceDatabase: source.database,
      targetDatabase: target.database,
      access: this.access,
      push,
      tenantIds,
      window,
      targetTakesWrites: kind === "last" || kind === "late",
      replaceExisting: kind === "full",
      again,
      say: (line) => void this.said.push(line),
      targetMigrated: true,
      isComparedLater: kind !== "full",
      tablesAtOnce: 8,
      ...(keysAtOnce === undefined ? {} : { keysAtOnce }),
      signal,
      ...(kind === "last" ? {} : { memory }),
      ...(only === undefined ? {} : { only }),
      ...(written === undefined ? {} : { written }),
      ...(later === undefined ? {} : { later }),
      ...(replaced === undefined ? {} : { replaced }),
      ...(limit === undefined ? {} : { limit }),
    });
  }
}
