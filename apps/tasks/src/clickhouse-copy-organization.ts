import process from "node:process";

import { createClient } from "@clickhouse/client";
import {
  assertDistinctCopyServers,
  ClickHouseOrganizationCopy,
  migrateClickHouseEndpoint,
  OrganizationCopyRefusedError,
  OrganizationCopyShortfallError,
  resolveOrganizationCopyEndpoints,
  type OrganizationCopyReport,
} from "@langwatch/clickhouse-migrations";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { ClickHousePasswordFile } from "@langwatch/process-stores/clickhouse-password-file";

import { parseCopyOrganizationArguments } from "./clickhouse-copy-organization.arguments.ts";
import type { TaskInput } from "./config.ts";

/** What the copy reads from the task input: the environment and the Postgres client. */
export interface CopyOrganizationInput {
  environment: TaskInput["environment"];
  connections: {
    database?: { client: Pick<PrismaClient, "organization" | "project"> } | null;
  };
}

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

/** The organization's id and the id of every project in its teams, archived ones included. */
async function tenantIdsOf({
  input,
  organizationId,
}: {
  input: CopyOrganizationInput;
  organizationId: string;
}): Promise<string[]> {
  const database = input.connections.database;
  if (!database)
    throw new Error("This task needs DATABASE_URL to list the organization's projects");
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

/** The shared password from CLICKHOUSE_PASSWORD_FILE; an empty or unreadable file is refused. */
async function sharedPasswordOf({ environment }: { environment: TaskInput["environment"] }) {
  const path = environment.CLICKHOUSE_PASSWORD_FILE;
  return path ? ClickHousePasswordFile.open({ path }).current() : undefined;
}

/**
 * Copies one organization's rows from the shared ClickHouse to its staged or live route, or
 * plans it. A real copy migrates the target first. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
export async function clickhouseCopyOrganization({
  input,
  args,
}: {
  input: CopyOrganizationInput;
  args: readonly string[];
}): Promise<OrganizationCopyReport> {
  const parsed = parseCopyOrganizationArguments(args);
  const sharedPassword = await sharedPasswordOf({ environment: input.environment });
  const endpoints = resolveOrganizationCopyEndpoints({
    source: { ...input.environment },
    organizationId: parsed.organizationId,
    label: parsed.label,
    sharedPassword,
  });
  const tenantIds = await tenantIdsOf({ input, organizationId: parsed.organizationId });
  const source = createClient({
    url: endpoints.sourceUrl,
    ...(sharedPassword && !new URL(endpoints.sourceUrl).password
      ? { password: sharedPassword }
      : {}),
    ...COPY_CLIENT_OPTIONS,
  });
  const target = createClient({
    url: endpoints.targetUrl,
    ...COPY_CLIENT_OPTIONS,
  });
  try {
    await assertDistinctCopyServers({
      source,
      target,
      sourceDatabase: endpoints.sourceDatabase,
      targetDatabase: endpoints.targetDatabase,
    });
    if (!parsed.dryRun) {
      await migrateClickHouseEndpoint({
        url: endpoints.targetUrl,
        source: { ...input.environment },
      });
    }
    const copy = ClickHouseOrganizationCopy.create({
      source,
      target,
      sourceDatabase: endpoints.sourceDatabase,
      targetDatabase: endpoints.targetDatabase,
      access: endpoints.access,
      tenantIds,
      window: { since: parsed.since, until: parsed.until },
      excluded: parsed.excluded,
      targetTakesWrites: !endpoints.targetStaged,
    });
    const report = parsed.dryRun ? await copy.plan() : await copy.copy();
    printReport(report);
    return report;
  } catch (error) {
    const failed =
      error instanceof OrganizationCopyRefusedError ||
      error instanceof OrganizationCopyShortfallError;
    if (failed) printReport(error.report);
    throw error;
  } finally {
    await Promise.allSettled([source.close(), target.close()]);
  }
}

function printReport(report: OrganizationCopyReport): void {
  for (const line of formatCopyReport(report)) process.stdout.write(`${line}\n`);
}
