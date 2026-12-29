import process from "node:process";

import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { isPlacementId } from "@langwatch/clickhouse-client";
import {
  assertDistinctCopyServers,
  ClickHouseOrganizationCopy,
  findManagedCopyTarget,
  type MemoryGateServer,
  migrateClickHouseEndpoint,
  OrganizationCopyRefusedError,
  OrganizationCopyShortfallError,
  resolveOrganizationCopyBackEndpoints,
  resolveOrganizationCopyEndpoints,
  ServerMemoryGate,
  type OrganizationCopyReport,
} from "@langwatch/clickhouse-migrations";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { ClickHousePasswordFile } from "@langwatch/process-stores/clickhouse-password-file";

import {
  parseCopyOrganizationArguments,
  type ReadLimits,
  readLimitSettingsOf,
  type CopyDirection,
  type CopyOrganizationArguments,
} from "./clickhouse-copy-organization.arguments.ts";
import type { TaskInput } from "./config.ts";

/** What the copy reads from the task input: the environment and the Postgres client. */
export interface CopyOrganizationInput {
  environment: TaskInput["environment"];
  connections: {
    database?: { client: Pick<PrismaClient, "organization" | "project"> } | null;
  };
}

type Database = NonNullable<CopyOrganizationInput["connections"]["database"]>;

/** A copy can run for hours on one table: the server keeps the request alive with progress. */
const COPY_REQUEST_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const COPY_CLIENT_OPTIONS = {
  request_timeout: COPY_REQUEST_TIMEOUT_MS,
  clickhouse_settings: {
    send_progress_in_http_headers: 1,
    http_headers_progress_interval_ms: "60000",
  },
} as const;

/** What the copy does with a table, as the report line says it. */
function actionOf(plan: OrganizationCopyReport["tables"][number]["plan"]): string {
  if (plan.action === "refill") return `refill via ${plan.view} from ${plan.source}`;
  if (plan.action !== "copy") return plan.action;
  if (plan.catchUp !== null) return `catch up from the staged base (${plan.catchUp.kind})`;
  if (plan.replace) return "replace in full";
  return plan.timeColumn === null ? "copy" : `copy by ${plan.timeColumn}`;
}

/** One line per table: what happens to it, its counts and the verdict. */
function formatCopyReport(report: OrganizationCopyReport): string[] {
  const lines = report.tables.map(
    ({ plan, sourceRows, targetRowsBefore, targetRowsAfter, verdict, note }) => {
      const counts = [
        sourceRows === null ? "" : `source=${sourceRows}`,
        targetRowsBefore === null ? "" : `target_before=${targetRowsBefore}`,
        targetRowsAfter === null ? "" : `target_after=${targetRowsAfter}`,
      ].filter((part) => part !== "");
      return [plan.table, actionOf(plan), verdict, ...counts, note ?? ""]
        .filter((part) => part !== "")
        .join("  ");
    },
  );
  const mode = report.dryRun ? "dry run: nothing was written" : "copied";
  return [
    ...lines,
    `${mode}; ${report.refusals.length} refused, ${report.shortfalls.length} short`,
  ];
}

export function databaseOf(input: CopyOrganizationInput): Database {
  const database = input.connections.database;
  if (!database)
    throw new Error("This task needs DATABASE_URL to list the organization's projects");
  return database;
}

/** The organization's id and the id of every project in its teams, archived ones included. */
export async function tenantIdsOf({
  database,
  organizationId,
}: {
  database: Database;
  organizationId: string;
}): Promise<string[]> {
  const organization = await database.client.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (organization === null) throw new Error(`No organization ${organizationId}`);
  const projects = await database.client.project.findMany({
    where: { team: { organizationId } },
    select: { id: true },
  });
  return [organizationId, ...projects.map((project) => project.id)];
}

/**
 * The tenants whose queued jobs an operator holds while the route changes. An old and a new process
 * that fold one trace on different servers each store a part of it, and no copy joins the parts.
 */
function pauseNoteOf({ tenantIds }: { tenantIds: readonly string[] }): string {
  return `tenants to pause in the Ops console while the route changes: ${tenantIds.join(", ")}`;
}

/** The shared password from CLICKHOUSE_PASSWORD_FILE; an empty or unreadable file is refused. */
export async function sharedPasswordOf({ environment }: { environment: TaskInput["environment"] }) {
  const path = environment.CLICKHOUSE_PASSWORD_FILE;
  return path ? ClickHousePasswordFile.open({ path }).current() : undefined;
}

/**
 * A client for one server, whose statements all keep to the limits. The password file's
 * password is used only where the URL carries none.
 */
export function clientOf({
  url,
  password,
  limits,
}: {
  url: string;
  password?: string | undefined;
  limits: ReadLimits;
}) {
  return createClient({
    url,
    ...(password && !new URL(url).password ? { password } : {}),
    ...COPY_CLIENT_OPTIONS,
    // A failure is thrown and reported by the task, and a move expects some of them.
    log: { level: ClickHouseLogLevel.OFF },
    clickhouse_settings: {
      ...COPY_CLIENT_OPTIONS.clickhouse_settings,
      ...readLimitSettingsOf(limits),
    },
  });
}

/**
 * The server's URL without its database, which every statement names itself: a dry
 * run then plans against a server whose database only a real copy creates.
 */
export function serverUrlOf({ url }: { url: string }): string {
  const server = new URL(url);
  server.pathname = "/";
  server.searchParams.delete("database");
  return server.toString();
}

/** The organization is recorded on another label than the one being copied back. */
class RecordedLabelMismatchError extends Error {
  readonly code = "recorded_label_mismatch";

  constructor({
    organizationId,
    recorded,
    label,
  }: {
    organizationId: string;
    recorded: string;
    label: string;
  }) {
    super(
      `${organizationId} is recorded on the ClickHouse label "${recorded}", not "${label}": refusing to release it`,
    );
    this.name = "RecordedLabelMismatchError";
  }
}

/** The organization's rows are on a placement, and this copy reads the shared server. */
class ServedByPlacementError extends Error {
  readonly code = "served_by_placement";

  constructor({ organizationId, recorded }: { organizationId: string; recorded: string }) {
    super(
      `${organizationId} is recorded on the placement "${recorded}", so its rows are not on the shared server: refusing to copy it from there`,
    );
    this.name = "ServedByPlacementError";
  }
}

/** Refuses an organization on a placement: the shared server would give a copy without its rows. */
async function assertNotOnPlacement({
  database,
  organizationId,
}: {
  database: Database;
  organizationId: string;
}): Promise<void> {
  const row = await database.client.organization.findUnique({
    where: { id: organizationId },
    select: { privateClickHouseLabel: true },
  });
  const recorded = row?.privateClickHouseLabel ?? "";
  if (isPlacementId(recorded)) throw new ServedByPlacementError({ organizationId, recorded });
}

/**
 * The route the organization's statements were recorded under, which the stores refuse to serve
 * from shared while it is set. Only the label being copied back is ever released.
 */
async function recordedLabelOf({
  database,
  organizationId,
  label,
}: {
  database: Database;
  organizationId: string;
  label: string;
}): Promise<string | null> {
  const row = await database.client.organization.findUnique({
    where: { id: organizationId },
    select: { privateClickHouseLabel: true },
  });
  const recorded = row?.privateClickHouseLabel ?? null;
  if (recorded !== null && recorded !== label) {
    throw new RecordedLabelMismatchError({ organizationId, recorded, label });
  }
  return recorded;
}

/** Clears the recorded label, only while it is still the one being copied back. */
async function releaseRecordedLabel({
  database,
  organizationId,
  label,
}: {
  database: Database;
  organizationId: string;
  label: string;
}): Promise<void> {
  await database.client.organization.updateMany({
    where: { id: organizationId, privateClickHouseLabel: label },
    data: { privateClickHouseLabel: null },
  });
}

function memoryGateOf({
  parsed: { maxServerMemoryPercent: maxPercent },
  servers,
}: {
  parsed: CopyOrganizationArguments;
  servers: readonly MemoryGateServer[];
}): ServerMemoryGate {
  const say = (line: string) => void process.stdout.write(`${line}\n`);
  return ServerMemoryGate.create({ servers, maxPercent, say });
}

/** One copy between two servers, with what the task does around it. */
interface CopyRun {
  source: ClickHouseClient;
  target: ClickHouseClient;
  sourceDatabase: string;
  targetDatabase: string;
  /** Before a real copy plans: the forward copy migrates its target. */
  prepare: (() => Promise<void>) | null;
  copy: ClickHouseOrganizationCopy;
  /** After a real copy's plan is accepted and before it writes. */
  beforeWrite: (() => Promise<void>) | undefined;
  /** Lines printed before the report. */
  notes: string[];
}

/** From shared to the organization's staged or live route; a real copy migrates the target. */
async function copyOut({
  input,
  parsed,
  sharedPassword,
}: {
  input: CopyOrganizationInput;
  parsed: CopyOrganizationArguments;
  sharedPassword: string | undefined;
}): Promise<CopyRun> {
  const endpoints = resolveOrganizationCopyEndpoints({
    source: { ...input.environment },
    organizationId: parsed.organizationId,
    label: parsed.label,
    sharedPassword,
  });
  const { organizationId } = parsed;
  const database = databaseOf(input);
  const tenantIds = await tenantIdsOf({ database, organizationId });
  await assertNotOnPlacement({ database, organizationId });
  const source = clientOf({ url: endpoints.sourceUrl, password: sharedPassword, limits: parsed });
  const target = clientOf({ url: serverUrlOf({ url: endpoints.targetUrl }), limits: parsed });
  const isManaged = endpoints.targetKind === "managed";
  const managedTarget = isManaged
    ? await findManagedCopyTarget({ client: target }).catch(async (error: unknown) => {
        await Promise.allSettled([source.close(), target.close()]);
        throw error;
      })
    : undefined;
  return {
    source,
    target,
    sourceDatabase: endpoints.sourceDatabase,
    targetDatabase: endpoints.targetDatabase,
    prepare: () =>
      migrateClickHouseEndpoint({
        url: endpoints.targetUrl,
        appUrl: endpoints.targetAppUrl,
        source: { ...input.environment },
        serverKind: endpoints.targetKind,
      }),
    copy: ClickHouseOrganizationCopy.create({
      source,
      target,
      sourceDatabase: endpoints.sourceDatabase,
      targetDatabase: endpoints.targetDatabase,
      access: endpoints.access,
      tenantIds,
      window: { since: parsed.since, until: parsed.until },
      excluded: parsed.excluded,
      targetTakesWrites: !endpoints.targetStaged,
      ...(managedTarget ? { push: true, ...managedTarget } : {}),
      minFreeDiskPercent: parsed.minFreeDiskPercent,
      memory: memoryGateOf({
        parsed,
        servers: [
          { client: source, cluster: input.environment.CLICKHOUSE_CLUSTER },
          { client: target, cluster: managedTarget?.targetCluster },
        ],
      }),
    }),
    beforeWrite: undefined,
    notes: [
      ...(isManaged ? ["the target is managed: shared writes the rows to it"] : []),
      pauseNoteOf({ tenantIds }),
    ],
  };
}

/**
 * From the organization's own server back to shared, which its deploys migrate. Before the flip
 * the live route is the source; after it the retired route is. Processes with the retired route
 * already serve the organization from shared; the run releases the recorded label for the rest.
 */
async function copyBack({
  input,
  parsed,
  sharedPassword,
}: {
  input: CopyOrganizationInput;
  parsed: CopyOrganizationArguments;
  sharedPassword: string | undefined;
}): Promise<CopyRun> {
  const endpoints = resolveOrganizationCopyBackEndpoints({
    source: { ...input.environment },
    organizationId: parsed.organizationId,
    label: parsed.label,
  });
  const { organizationId, label } = parsed;
  const database = databaseOf(input);
  const tenantIds = await tenantIdsOf({ database, organizationId });
  const recorded = endpoints.sourceRetired
    ? await recordedLabelOf({ database, organizationId, label })
    : null;
  const source = clientOf({ url: endpoints.sourceUrl, limits: parsed });
  const target = clientOf({ url: endpoints.targetUrl, password: sharedPassword, limits: parsed });
  const phase = endpoints.sourceRetired
    ? `after the flip back: ${endpoints.sourceVariable} is retired and shared takes the organization's writes`
    : `before the flip back: ${endpoints.sourceVariable} still routes the organization`;
  const release =
    recorded === null
      ? []
      : [
          parsed.dryRun
            ? `would release the recorded ClickHouse label "${recorded}" once the plan is accepted`
            : `releases the recorded ClickHouse label "${recorded}" once the plan is accepted`,
        ];
  return {
    source,
    target,
    sourceDatabase: endpoints.sourceDatabase,
    targetDatabase: endpoints.targetDatabase,
    prepare: null,
    copy: ClickHouseOrganizationCopy.create({
      source,
      target,
      sourceDatabase: endpoints.sourceDatabase,
      targetDatabase: endpoints.targetDatabase,
      access: endpoints.access,
      tenantIds,
      window: { since: parsed.since, until: parsed.until },
      excluded: parsed.excluded,
      targetTakesWrites: endpoints.sourceRetired,
      replaceExisting: parsed.replaceExisting,
      refuseExistingRows: true,
      targetMigrated: true,
      // Shared's own cluster: the catch-up reads the query log of each of its replicas.
      targetCluster: input.environment.CLICKHOUSE_CLUSTER,
      minFreeDiskPercent: parsed.minFreeDiskPercent,
      memory: memoryGateOf({
        parsed,
        servers: [
          { client: source, cluster: undefined },
          { client: target, cluster: input.environment.CLICKHOUSE_CLUSTER },
        ],
      }),
    }),
    beforeWrite:
      recorded === null
        ? undefined
        : () => releaseRecordedLabel({ database, organizationId, label }),
    notes: [`copy back to shared, ${phase}`, ...release, pauseNoteOf({ tenantIds })],
  };
}

/**
 * Copies one organization's rows from the shared ClickHouse to its staged or live route, or back
 * from that server to shared (`direction: "back"`), or plans it. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
export async function clickhouseCopyOrganization({
  input,
  args,
  direction = "out",
}: {
  input: CopyOrganizationInput;
  args: readonly string[];
  direction?: CopyDirection;
}): Promise<OrganizationCopyReport> {
  const parsed = parseCopyOrganizationArguments(args, { direction });
  const sharedPassword = await sharedPasswordOf({ environment: input.environment });
  const run =
    direction === "back"
      ? await copyBack({ input, parsed, sharedPassword })
      : await copyOut({ input, parsed, sharedPassword });
  try {
    await assertDistinctCopyServers(run);
    for (const note of run.notes) process.stdout.write(`${note}\n`);
    if (!parsed.dryRun) await run.prepare?.();
    const report = parsed.dryRun
      ? await run.copy.plan()
      : await run.copy.copy({ beforeWrite: run.beforeWrite });
    printReport(report);
    return report;
  } catch (error) {
    const failed =
      error instanceof OrganizationCopyRefusedError ||
      error instanceof OrganizationCopyShortfallError;
    if (failed) printReport(error.report);
    throw error;
  } finally {
    await Promise.allSettled([run.source.close(), run.target.close()]);
  }
}

function printReport(report: OrganizationCopyReport): void {
  for (const line of formatCopyReport(report)) process.stdout.write(`${line}\n`);
}
