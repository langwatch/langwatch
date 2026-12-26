/**
 * Moves one organization to its staged ClickHouse server, or back, while the platform runs.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import process from "node:process";

import type { ClickHouseClient } from "@clickhouse/client";
import {
  AliasFence,
  alignShapes,
  fenceLabelOf,
  assertDistinctCopyServers,
  assertSameShapes,
  ClickHouseOrganizationCopy,
  describeEstimate,
  findManagedCopyTarget,
  migrateClickHouseEndpoint,
  type MoveCopyRequest,
  type MoveFence,
  type MoveStep,
  type MoveTiming,
  OrganizationMove,
  OrganizationMoveContents,
  type OrganizationMoveEndpoints,
  OrganizationMoveServer,
  resolveOrganizationMoveEndpoints,
  RoleFence,
  ServerMemoryGate,
  shapeDifferences,
} from "@langwatch/clickhouse-migrations";
import {
  OrganizationMoveLedger,
  type OrganizationMoveClient,
} from "@langwatch/process-stores/organization-move-ledger";
import { ledgerTables, type UpgradePostgres } from "@langwatch/upgrade";

import { readLimitSettingsOf } from "./clickhouse-copy-organization.arguments.ts";
import {
  type CopyOrganizationInput,
  clientOf,
  databaseOf,
  serverUrlOf,
  sharedPasswordOf,
  tenantIdsOf,
} from "./clickhouse-copy-organization.ts";
import {
  type MoveOrganizationArguments,
  parseMoveOrganizationArguments,
} from "./clickhouse-move-organization.arguments.ts";
import type { TaskInput } from "./config.ts";
import { type LwqlProvisioningDatabase, openStagedLwql } from "./lwql-provision.ts";
import type { LeasedRun } from "./migration-lock.ts";

export interface MoveOrganizationInput extends CopyOrganizationInput {
  readonly config?: Pick<TaskInput["config"], "skipLwqlProvision">;
  /** The secrets the app boots with, so LangWatchQL's reader gets the password the app sends. */
  readonly chain?: Pick<TaskInput["chain"], "fetch" | "fetchFamily">;
  readonly connections: {
    readonly database?:
      | (NonNullable<CopyOrganizationInput["connections"]["database"]> & {
          readonly client: OrganizationMoveClient & LwqlProvisioningDatabase;
          /** Where the upgrade ledger, and the roster of serving processes in it, are found. */
          readonly sql: UpgradePostgres;
          /** The upgrade lease: migrations and a move change the same tables, so one runs. */
          readonly hold: (run: LeasedRun) => Promise<void>;
        })
      | null;
  };
}

/** Tables beside each other while writes run, and while they wait. */
const TABLES_AT_ONCE = { full: 1, delta: 2, last: 8, late: 1 } as const;

/** Projects made since the copy began: most before writes wait, the rest once they run again. */
const KEYS_ARE_FILLED_AFTER: ReadonlySet<MoveStep> = new Set(["prepared", "switched"]);

interface Side {
  readonly server: OrganizationMoveServer;
  /** The same server for statements that keep to the read limits. */
  readonly limited: ClickHouseClient;
  /** What closes this server for the organization's writes. */
  readonly fence: MoveFence;
}

/** The task, with the timing, the steps and the LangWatchQL a test may change. */
export async function clickhouseMoveOrganization({
  input,
  args,
  timing = {},
  afterStep,
  openLwql = openStagedLwql,
}: {
  input: MoveOrganizationInput;
  args: readonly string[];
  timing?: Partial<MoveTiming>;
  afterStep?: (step: MoveStep) => Promise<void>;
  openLwql?: typeof openStagedLwql;
}): Promise<void> {
  const parsed = parseMoveOrganizationArguments(args);
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  const run = ({ signal }: { signal?: AbortSignal }) =>
    withServers({
      input,
      parsed,
      use: (servers) =>
        parsed.action === "undo"
          ? undoMove({ servers, parsed })
          : move({ servers, input, parsed, timing, afterStep, openLwql, signal }),
    });
  // A plan writes nothing, so it runs beside a deploy.
  if (parsed.action === "plan") await run({});
  else await database.hold(run);
}

/** The two servers of a move, each reached only once it is asked for. */
interface Servers {
  readonly endpoints: OrganizationMoveEndpoints;
  readonly ledger: OrganizationMoveLedger;
  readonly open: Readonly<Record<"shared" | "staged", () => Promise<Side>>>;
}

const say = (line: string) => void process.stdout.write(`${line}\n`);

async function withServers({
  input,
  parsed,
  use,
}: {
  input: MoveOrganizationInput;
  parsed: MoveOrganizationArguments;
  use: (servers: Servers) => Promise<void>;
}): Promise<void> {
  const { organizationId, label, direction } = parsed;
  const ways = fenceLabelOf({ label, organizationId });
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  const environment = { ...input.environment };
  const sharedPassword = await sharedPasswordOf({ environment });
  const endpoints = resolveOrganizationMoveEndpoints({
    source: environment,
    organizationId,
    label,
    direction,
    isUndo: parsed.action === "undo",
    sharedPassword,
  });
  const clients: ClickHouseClient[] = [];
  const open: OpenClient = ({ url, password, isLimited }) => {
    // What writes wait for reads at full speed, but keeps to the memory limit too.
    const limits = isLimited ? parsed : { ...parsed, maxThreads: 0, maxReadMibPerSecond: 0 };
    const client = clientOf({ url, password, limits });
    clients.push(client);
    return client;
  };
  try {
    const ledger = OrganizationMoveLedger.create({
      prisma: database.client,
      organizationId,
      label,
      rosterTable: (await ledgerTables({ postgres: database.sql })).roster,
    });
    await use({
      endpoints,
      ledger,
      open: {
        staged: () => stagedSideOf({ endpoints, label: ways, open }),
        shared: () => sharedSideOf({ endpoints, label: ways, open, sharedPassword, environment }),
      },
    });
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
  }
}

/** Opens the organization with the server that serves it first: the other one may be down. */
async function undoMove({
  servers: { ledger, open },
  parsed: { label },
}: {
  servers: Servers;
  parsed: MoveOrganizationArguments;
}): Promise<void> {
  const { recordedLabel } = await ledger.read();
  const [servedBy, other] =
    recordedLabel === label ? (["staged", "shared"] as const) : (["shared", "staged"] as const);
  const { fence: serving } = await open[servedBy]();
  await OrganizationMove.reopen({ ledger, serving, note: "Undone by the operator" });
  say("Opened on the server that serves the organization now");
  await OrganizationMove.dropWays({ fence: serving });
  try {
    await OrganizationMove.dropWays({ fence: (await open[other]()).fence });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    say(
      `The ${other} server may keep leftovers of the move, undo again once it answers: ${reason}`,
    );
  }
}

async function move({
  servers: { endpoints, ledger, open },
  input,
  parsed,
  timing,
  afterStep,
  openLwql,
  signal,
}: {
  servers: Servers;
  input: MoveOrganizationInput;
  parsed: MoveOrganizationArguments;
  timing: Partial<MoveTiming>;
  afterStep: ((step: MoveStep) => Promise<void>) | undefined;
  openLwql: typeof openStagedLwql;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const { organizationId, label, direction, goneAfterMs, action } = parsed;
  const lwql =
    action === "run" && direction === "out"
      ? await makeStagedReady({ servers: { endpoints, open }, input, organizationId, openLwql })
      : undefined;
  const [staged, shared] = [await open.staged(), await open.shared()];
  const [source, target] = direction === "out" ? [shared, staged] : [staged, shared];
  await assertDistinctCopyServers({
    source: source.server.client,
    target: target.server.client,
    sourceDatabase: source.server.database,
    targetDatabase: target.server.database,
  });
  const servers = { source: source.server, target: target.server };
  if (action === "plan" && direction === "out") await sayWhatIsMadeAgain(servers);
  else await assertSameShapes(servers);
  const memory = ServerMemoryGate.create({
    servers: [source.server, target.server],
    maxPercent: parsed.maxServerMemoryPercent,
    say,
  });
  let areKeysLate = false;
  const driver = OrganizationMove.create({
    ledger,
    direction,
    label,
    tenantIds: () => tenantIdsOf({ database: databaseOf(input), organizationId }),
    source: source.server,
    target: target.server,
    fences: { source: source.fence, target: target.fence },
    contents: await OrganizationMoveContents.open({
      source: source.server,
      target: target.server,
      settings: readLimitSettingsOf(parsed),
      tablesAtOnce: TABLES_AT_ONCE.last,
    }),
    copyOf: (request) => copyOf({ request, source, target, endpoints, memory, parsed }),
    memory,
    say,
    timing: { ...timing, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
    signal,
    afterStep: async (step) => {
      if (KEYS_ARE_FILLED_AFTER.has(step)) {
        areKeysLate = false;
        await lwql?.fillProjectKeys().catch((error: unknown) => {
          areKeysLate = true;
          sayKeysAreLate(error);
        });
      }
      await afterStep?.(step);
    },
  });
  if (action === "plan") await planMove({ driver, ledger });
  else await runMove({ driver, areKeysLate: () => areKeysLate });
}

/**
 * What the staged server needs before anything is copied there: the shared server's schema, the
 * app's own user of a managed server, and LangWatchQL, which it returns where that is turned on.
 */
async function makeStagedReady({
  servers: {
    endpoints: { staged, isStagedManaged },
    open,
  },
  input,
  organizationId,
  openLwql,
}: {
  servers: Pick<Servers, "endpoints" | "open">;
  input: MoveOrganizationInput;
  organizationId: string;
  openLwql: typeof openStagedLwql;
}): ReturnType<typeof openStagedLwql> {
  const client = input.connections.database?.client;
  const lwql = await openLwql({ ...input, client, organizationId });
  await migrateClickHouseEndpoint({
    url: staged.url,
    appUrl: staged.appUrl,
    source: { ...input.environment },
    serverKind: isStagedManaged ? "managed" : "self-run",
  });
  const { server: source } = await open.shared();
  const { server: target } = await open.staged();
  await alignShapes({ source, target, say });
  if (lwql === undefined) {
    say("LangWatchQL is not provisioned on the staged server: SKIP_LWQL_PROVISION is set");
    return undefined;
  }
  // An upgrade waits for the lease this move holds, so no other run provisions the server in time.
  await lwql.provision();
  say(`LangWatchQL is ready there; ${await lwql.fillProjectKeys()} project keys written`);
  return lwql;
}

/** A run makes tables of the new server like the old server's, which a dry run only says. */
async function sayWhatIsMadeAgain(servers: Parameters<typeof shapeDifferences>[0]): Promise<void> {
  const tables = (await shapeDifferences(servers)).map(({ table }) => table);
  if (tables.length > 0) say(`A run first makes again, as they are empty: ${tables.join(", ")}`);
}

/** The app writes the keys that are missing here some minutes later. */
function sayKeysAreLate(error: unknown): void {
  const reason = error instanceof Error ? error.name : "unknown error";
  say(
    `LangWatchQL refuses projects made since the copy began until the app writes keys: ${reason}`,
  );
}

async function planMove({
  driver,
  ledger,
}: {
  driver: OrganizationMove;
  ledger: OrganizationMoveLedger;
}): Promise<void> {
  const record = await ledger.read();
  say(`Now: ${record.recordedLabel ?? "shared"}, ${record.phase}, change ${record.number}`);
  if (record.note !== null) say(`Last change: ${record.note}`);
  say(describeEstimate(await driver.estimate()));
  say("dry run: nothing was written");
}

async function runMove({
  driver,
  areKeysLate,
}: {
  driver: OrganizationMove;
  /** Whether the keys LangWatchQL reads were not written after the last step that writes them. */
  areKeysLate: () => boolean;
}): Promise<void> {
  const { late, unchecked, isLateWatched } = await driver.run();
  if (areKeysLate()) say("LangWatchQL still waits for the app to write the keys of new projects");
  if (late.length > 0) throw new LateRowsError(late);
  if (!isLateWatched) say("The move has ended; late rows were not looked for");
  else if (unchecked.length === 0) say("The move has ended");
  else say(`The move has ended; late changes are not known for ${unchecked.join(", ")}`);
}

/** The switch is done, and the old server changed in a way that no added row brings over. */
class LateRowsError extends Error {
  readonly code = "late_rows_on_the_old_server";

  constructor(late: readonly { readonly table: string }[]) {
    const tables = [...new Set(late.map(({ table }) => table))].join(", ");
    super(
      `The switch is done, but ${late.length} partitions of the old server changed after it and were not brought over, in ${tables}`,
    );
    this.name = "LateRowsError";
  }
}

type OpenClient = (options: {
  url: string;
  password?: string | undefined;
  isLimited: boolean;
}) => ClickHouseClient;

async function stagedSideOf({
  endpoints: { staged, isStagedManaged },
  label,
  open,
}: {
  endpoints: OrganizationMoveEndpoints;
  label: string;
  open: OpenClient;
}): Promise<Side> {
  const url = serverUrlOf({ url: staged.url });
  const client = open({ url, isLimited: false });
  const cluster = isStagedManaged
    ? (await findManagedCopyTarget({ client })).targetCluster
    : undefined;
  const { database } = staged;
  const server = await OrganizationMoveServer.open({ client, database, cluster });
  return {
    server,
    limited: open({ url, isLimited: true }),
    fence:
      staged.appUrl === undefined
        ? AliasFence.create({ server, label })
        : RoleFence.create({
            server,
            app: open({ url: staged.appUrl, isLimited: false }),
            user: decodeURIComponent(new URL(staged.appUrl).username),
            label,
          }),
  };
}

async function sharedSideOf({
  endpoints: { shared },
  label,
  open,
  sharedPassword: password,
  environment,
}: {
  endpoints: OrganizationMoveEndpoints;
  label: string;
  open: OpenClient;
  sharedPassword: string | undefined;
  environment: MoveOrganizationInput["environment"];
}): Promise<Side> {
  const server = await OrganizationMoveServer.open({
    client: open({ url: shared.url, password, isLimited: false }),
    database: shared.database,
    cluster: environment.CLICKHOUSE_CLUSTER,
  });
  return {
    server,
    limited: open({ url: shared.url, password, isLimited: true }),
    fence: AliasFence.create({ server, label }),
  };
}

function copyOf({
  request,
  source,
  target,
  endpoints,
  memory,
  parsed: { minFreeDiskPercent },
}: {
  request: MoveCopyRequest;
  source: Side;
  target: Side;
  endpoints: OrganizationMoveEndpoints;
  memory: ServerMemoryGate;
  parsed: MoveOrganizationArguments;
}): ClickHouseOrganizationCopy {
  const { kind, tenantIds, window, only, written, later, replaced, limit, signal } = request;
  const isLast = kind === "last";
  const { cluster, replicas } = target.server;
  return ClickHouseOrganizationCopy.create({
    source: isLast ? source.server.client : source.limited,
    target: isLast ? target.server.client : target.limited,
    sourceDatabase: source.server.database,
    targetDatabase: target.server.database,
    access: endpoints.access,
    push: endpoints.direction === "out" && endpoints.isStagedManaged,
    tenantIds,
    window,
    // The last copy adds to what the deltas left and deletes nothing, so it is short.
    targetTakesWrites: isLast || kind === "late",
    replaceExisting: kind === "full",
    targetMigrated: true,
    tablesAtOnce: TABLES_AT_ONCE[kind],
    signal,
    sourceCluster: source.server.cluster,
    // The move says what the full copy fell short of, and compares every other one itself.
    isComparedLater: kind !== "full",
    ...(isLast ? {} : { memory, minFreeDiskPercent }),
    ...(cluster === undefined ? {} : { targetCluster: cluster, targetReplicas: replicas }),
    ...(only === undefined ? {} : { only }),
    ...(written === undefined ? {} : { written }),
    ...(later === undefined ? {} : { later }),
    ...(replaced === undefined ? {} : { replaced }),
    ...(limit === undefined ? {} : { limit }),
  });
}
