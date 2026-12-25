/**
 * Moves one organization to its staged ClickHouse server, or back, while the platform runs.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import process from "node:process";

import type { ClickHouseClient } from "@clickhouse/client";
import {
  AliasFence,
  assertDistinctCopyServers,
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
  sharedPasswordOf,
  tenantIdsOf,
} from "./clickhouse-copy-organization.ts";
import {
  type MoveOrganizationArguments,
  parseMoveOrganizationArguments,
} from "./clickhouse-move-organization.arguments.ts";

export interface MoveOrganizationInput extends CopyOrganizationInput {
  readonly connections: {
    readonly database?:
      | (NonNullable<CopyOrganizationInput["connections"]["database"]> & {
          readonly client: OrganizationMoveClient;
          /** Where the upgrade ledger, and the roster of serving processes in it, are found. */
          readonly sql: UpgradePostgres;
          /** The upgrade lease: migrations and a move change the same tables, so one runs. */
          readonly hold: (run: () => Promise<void>) => Promise<void>;
        })
      | null;
  };
}

/** Tables beside each other while writes run, and while they wait. */
const TABLES_AT_ONCE = { full: 1, delta: 2, last: 8 } as const;

interface Side {
  readonly server: OrganizationMoveServer;
  /** The same server for statements that keep to the read limits. */
  readonly limited: ClickHouseClient;
  /** What closes this server for the organization's writes. */
  readonly fence: MoveFence;
}

/** The task, with the timing and the steps a test may change. */
export async function clickhouseMoveOrganization({
  input,
  args,
  timing = {},
  afterStep,
}: {
  input: MoveOrganizationInput;
  args: readonly string[];
  timing?: Partial<MoveTiming>;
  afterStep?: (step: MoveStep) => Promise<void>;
}): Promise<void> {
  const parsed = parseMoveOrganizationArguments(args);
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  const run = () => moveUnderLease({ input, parsed, timing, afterStep });
  // A plan writes nothing, so it runs beside a deploy.
  if (parsed.action === "plan") await run();
  else await database.hold(run);
}

async function moveUnderLease({
  input,
  parsed,
  timing,
  afterStep,
}: {
  input: MoveOrganizationInput;
  parsed: MoveOrganizationArguments;
  timing: Partial<MoveTiming>;
  afterStep: ((step: MoveStep) => Promise<void>) | undefined;
}): Promise<void> {
  const { organizationId, label, direction, goneAfterMs } = parsed;
  const say = (line: string) => void process.stdout.write(`${line}\n`);
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  const environment = { ...input.environment };
  const sharedPassword = await sharedPasswordOf({ environment });
  const endpoints = resolveOrganizationMoveEndpoints({
    source: environment,
    organizationId,
    label,
    direction,
    sharedPassword,
  });
  const tenantIds = await tenantIdsOf({ database: databaseOf(input), organizationId });
  if (parsed.action === "run" && direction === "out") {
    // The same schema as shared, and the app's own user of a managed server.
    await migrateClickHouseEndpoint({
      url: endpoints.staged.url,
      appUrl: endpoints.staged.appUrl,
      source: environment,
      serverKind: endpoints.isStagedManaged ? "managed" : "self-run",
    });
  }
  const clients: ClickHouseClient[] = [];
  const open = (options: { url: string; password?: string | undefined; isLimited: boolean }) => {
    const limits = options.isLimited ? parsed : { maxThreads: 0, maxReadMibPerSecond: 0 };
    const client = clientOf({ url: options.url, password: options.password, limits });
    clients.push(client);
    return client;
  };
  try {
    const { source, target } = await sidesOf({
      endpoints,
      label,
      open,
      sharedPassword,
      environment,
    });
    await assertDistinctCopyServers({
      source: source.server.client,
      target: target.server.client,
      sourceDatabase: source.server.database,
      targetDatabase: target.server.database,
    });
    const ledger = OrganizationMoveLedger.create({
      prisma: database.client,
      organizationId,
      label,
      rosterTable: (await ledgerTables({ postgres: database.sql })).roster,
    });
    const move = OrganizationMove.create({
      ledger,
      direction,
      label,
      tenantIds,
      source: source.server,
      target: target.server,
      fences: { source: source.fence, target: target.fence },
      contents: await OrganizationMoveContents.open({
        source: source.server,
        target: target.server,
        tenantIds,
        settings: readLimitSettingsOf(parsed),
        tablesAtOnce: TABLES_AT_ONCE.last,
      }),
      copyOf: (request) => copyOf({ request, source, target, endpoints, tenantIds }),
      say,
      timing: { ...timing, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
      ...(afterStep === undefined ? {} : { afterStep }),
    });
    await act({ action: parsed.action, move, ledger, say });
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
  }
}

async function act({
  action,
  move,
  ledger,
  say,
}: {
  action: MoveOrganizationArguments["action"];
  move: OrganizationMove;
  ledger: OrganizationMoveLedger;
  say: (line: string) => void;
}): Promise<void> {
  if (action === "undo") {
    await move.undo({ note: "Undone by the operator" });
    say("Opened on the server that serves the organization now");
  } else if (action === "plan") {
    const record = await ledger.read();
    say(`Now: ${record.recordedLabel ?? "shared"}, ${record.phase}, change ${record.number}`);
    if (record.note !== null) say(`Last change: ${record.note}`);
    say(describeEstimate(await move.estimate()));
    say("dry run: nothing was written");
  } else {
    const { late } = await move.run();
    if (late.length > 0) throw new LateRowsError(late.length);
    say("The move has ended");
  }
}

/** The switch is done, and the old server holds rows the new one has not: an operator decides. */
class LateRowsError extends Error {
  readonly code = "late_rows_on_the_old_server";

  constructor(partitions: number) {
    super(`The switch is done, but ${partitions} partitions of the old server changed after it`);
    this.name = "LateRowsError";
  }
}

async function sidesOf({
  endpoints,
  label,
  open,
  sharedPassword,
  environment,
}: {
  endpoints: OrganizationMoveEndpoints;
  label: string;
  open: (options: {
    url: string;
    password?: string | undefined;
    isLimited: boolean;
  }) => ClickHouseClient;
  sharedPassword: string | undefined;
  environment: MoveOrganizationInput["environment"];
}): Promise<{ source: Side; target: Side }> {
  const { shared, staged, isStagedManaged, direction } = endpoints;
  const own = open({ url: staged.url, isLimited: false });
  const cluster = isStagedManaged
    ? (await findManagedCopyTarget({ client: own })).targetCluster
    : undefined;
  const stagedServer = await OrganizationMoveServer.open({
    client: own,
    database: staged.database,
    cluster,
  });
  const stagedSide = {
    server: stagedServer,
    limited: open({ url: staged.url, isLimited: true }),
    fence:
      staged.appUrl === undefined
        ? AliasFence.create({ server: stagedServer, label })
        : RoleFence.create({
            server: stagedServer,
            app: open({ url: staged.appUrl, isLimited: false }),
            user: decodeURIComponent(new URL(staged.appUrl).username),
            label,
          }),
  };
  const sharedServer = await OrganizationMoveServer.open({
    client: open({ url: shared.url, password: sharedPassword, isLimited: false }),
    database: shared.database,
    cluster: environment.CLICKHOUSE_CLUSTER,
  });
  const sharedSide = {
    server: sharedServer,
    limited: open({ url: shared.url, password: sharedPassword, isLimited: true }),
    fence: AliasFence.create({ server: sharedServer, label }),
  };
  return direction === "out"
    ? { source: sharedSide, target: stagedSide }
    : { source: stagedSide, target: sharedSide };
}

function copyOf({
  request,
  source,
  target,
  endpoints,
  tenantIds,
}: {
  request: MoveCopyRequest;
  source: Side;
  target: Side;
  endpoints: OrganizationMoveEndpoints;
  tenantIds: readonly string[];
}): ClickHouseOrganizationCopy {
  const { kind, window, only, replaced, limit } = request;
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
    targetTakesWrites: isLast,
    replaceExisting: kind === "full",
    targetMigrated: true,
    tablesAtOnce: TABLES_AT_ONCE[kind],
    // The move says what the full copy fell short of, and compares every other one itself.
    isComparedLater: kind !== "full",
    ...(cluster === undefined ? {} : { targetCluster: cluster, targetReplicas: replicas }),
    ...(only === undefined ? {} : { only }),
    ...(replaced === undefined ? {} : { replaced }),
    ...(limit === undefined ? {} : { limit }),
  });
}
