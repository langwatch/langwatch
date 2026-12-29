/**
 * The two servers of a move, as its tasks reach them: the shared one, and the one that an
 * organization or a placement has. Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  AliasFence,
  assertDistinctCopyServers,
  assertSameShapes,
  ClickHouseOrganizationCopy,
  findManagedCopyTarget,
  type MoveCopyRequest,
  type MoveFence,
  OrganizationMove,
  OrganizationMoveContents,
  type OrganizationMoveEndpoints,
  type OrganizationMoveOptions,
  OrganizationMoveServer,
  RoleFence,
  sayShapesToAlign,
  ServerMemoryGate,
} from "@langwatch/clickhouse-migrations";

import { type ReadLimits, readLimitSettingsOf } from "./clickhouse-copy-organization.arguments.ts";
import { clientOf, serverUrlOf } from "./clickhouse-copy-organization.ts";
import type { TaskInput } from "./config.ts";

/** Tables beside each other while writes run, and while they wait. */
const TABLES_AT_ONCE = { full: 1, delta: 2, last: 8, late: 1 } as const;

export interface MoveSide {
  readonly server: OrganizationMoveServer;
  /** The same server for statements that keep to the read limits. */
  readonly limited: ClickHouseClient;
  /** What closes this server for the writes that move. */
  readonly fence: MoveFence;
}

/** Each server, reached only once it is asked for: one of them may be down. */
export type OpenSides = Readonly<Record<"shared" | "staged", () => Promise<MoveSide>>>;

type OpenClient = (options: {
  url: string;
  password?: string | undefined;
  isLimited: boolean;
}) => ClickHouseClient;

/** Runs `use` with the two servers, and closes every client it opened. */
export async function withMoveSides({
  endpoints,
  fenceLabel: label,
  sharedPassword,
  environment,
  limits,
  hasOthers = false,
  use,
}: {
  endpoints: OrganizationMoveEndpoints;
  /** In the names of what the move makes on the servers. */
  fenceLabel: string;
  sharedPassword: string | undefined;
  environment: TaskInput["environment"];
  limits: ReadLimits;
  /** Whether organizations that do not move write on the staged server too. */
  hasOthers?: boolean;
  use: (open: OpenSides) => Promise<void>;
}): Promise<void> {
  const clients: ClickHouseClient[] = [];
  const open: OpenClient = ({ url, password, isLimited }) => {
    // What writes wait for reads at full speed, but keeps to the memory limit too.
    const kept = isLimited ? limits : { ...limits, maxThreads: 0, maxReadMibPerSecond: 0 };
    const client = clientOf({ url, password, limits: kept });
    clients.push(client);
    return client;
  };
  try {
    await use({
      staged: () => stagedSideOf({ endpoints, label, open, hasOthers }),
      shared: () => sharedSideOf({ endpoints, label, open, sharedPassword, environment }),
    });
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
  }
}

/** The driver of one move over the two servers, once both have the same tables. */
export async function openMoveDriver({
  endpoints,
  sides: { shared, staged },
  isPlan,
  limits,
  say,
  ...options
}: Pick<
  OrganizationMoveOptions,
  "ledger" | "label" | "tenantIds" | "copyBeganAt" | "timing" | "signal" | "afterStep" | "say"
> & {
  endpoints: OrganizationMoveEndpoints;
  sides: Record<"shared" | "staged", MoveSide>;
  /** A plan writes nothing, so it names the shapes that a run would align. */
  isPlan: boolean;
  limits: ReadLimits;
}): Promise<OrganizationMove> {
  const { direction } = endpoints;
  const [source, target] = direction === "out" ? [shared, staged] : [staged, shared];
  await assertDistinctCopyServers({
    source: source.server.client,
    target: target.server.client,
    sourceDatabase: source.server.database,
    targetDatabase: target.server.database,
  });
  const servers = { source: source.server, target: target.server };
  if (isPlan && direction === "out") await sayShapesToAlign({ ...servers, say });
  else await assertSameShapes(servers);
  const memory = ServerMemoryGate.create({
    servers: [source.server, target.server],
    maxPercent: limits.maxServerMemoryPercent,
    say,
  });
  return OrganizationMove.create({
    ...options,
    say,
    direction,
    source: source.server,
    target: target.server,
    fences: { source: source.fence, target: target.fence },
    contents: await OrganizationMoveContents.open({
      source: source.server,
      target: target.server,
      settings: readLimitSettingsOf(limits),
      tablesAtOnce: TABLES_AT_ONCE.last,
    }),
    copyOf: (request) => copyOf({ request, source, target, endpoints, memory, limits, say }),
    memory,
  });
}

async function stagedSideOf({
  endpoints: { staged, isStagedManaged },
  label,
  open,
  hasOthers,
}: {
  endpoints: OrganizationMoveEndpoints;
  label: string;
  open: OpenClient;
  hasOthers: boolean;
}): Promise<MoveSide> {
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
            hasOthers,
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
  environment: TaskInput["environment"];
}): Promise<MoveSide> {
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
  limits: { minFreeDiskPercent },
  say,
}: {
  request: MoveCopyRequest;
  source: MoveSide;
  target: MoveSide;
  endpoints: OrganizationMoveEndpoints;
  memory: ServerMemoryGate;
  limits: ReadLimits;
  say: (line: string) => void;
}): ClickHouseOrganizationCopy {
  const { kind, tenantIds, window, only, written, later, replaced, again, limit, signal } = request;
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
    again,
    say,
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
