import { readFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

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
import { Temporal } from "@langwatch/time";

import type { TaskInput } from "./config.ts";

/** A copy can run for hours on one table: the server keeps the request alive with progress. */
const COPY_REQUEST_TIMEOUT_MS = 12 * 60 * 60 * 1000;

const USAGE =
  "clickhouse-copy-organization --org <organizationId> --label <label> [--dry-run=false] [--since <ISO time>] [--until <ISO time>] [--exclude <table,table>]";

export interface CopyOrganizationArguments {
  organizationId: string;
  label: string;
  dryRun: boolean;
  since: string | undefined;
  until: string | undefined;
  excluded: string[];
}

function isoOrUndefined({ value, flag }: { value: string | undefined; flag: string }) {
  if (value === undefined) return undefined;
  try {
    return Temporal.Instant.from(value).toString();
  } catch {
    throw new Error(`${flag} is not an ISO time with a zone: ${value}`);
  }
}

/** `--dry-run` is on unless it is given as `false`: a copy writes only when asked to. */
export function parseCopyOrganizationArguments(args: readonly string[]): CopyOrganizationArguments {
  const { values } = parseArgs({
    args: [...args],
    options: {
      org: { type: "string" },
      label: { type: "string" },
      "dry-run": { type: "string", default: "true" },
      since: { type: "string" },
      until: { type: "string" },
      exclude: { type: "string" },
    },
    strict: true,
  });
  if (values.org === undefined || values.label === undefined) throw new Error(`Usage: ${USAGE}`);
  if (values["dry-run"] !== "true" && values["dry-run"] !== "false") {
    throw new Error(`--dry-run takes true or false. Usage: ${USAGE}`);
  }
  return {
    organizationId: values.org,
    label: values.label,
    dryRun: values["dry-run"] !== "false",
    since: isoOrUndefined({ value: values.since, flag: "--since" }),
    until: isoOrUndefined({ value: values.until, flag: "--until" }),
    excluded: (values.exclude ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  };
}

/** One line per table: what happens to it, its counts and the verdict. */
export function formatCopyReport(report: OrganizationCopyReport): string[] {
  const lines = report.tables.map(
    ({ plan, sourceRows, targetRowsBefore, targetRowsAfter, verdict, note }) => {
      const counts = [
        sourceRows === null ? "" : `source=${sourceRows}`,
        targetRowsBefore === null ? "" : `target_before=${targetRowsBefore}`,
        targetRowsAfter === null ? "" : `target_after=${targetRowsAfter}`,
      ].filter((part) => part !== "");
      const how =
        plan.action === "refill" ? `refill via ${plan.view} from ${plan.source}` : plan.action;
      const window =
        plan.action === "copy" && plan.timeColumn !== null ? ` by ${plan.timeColumn}` : "";
      return [plan.table, `${how}${window}`, verdict, ...counts, note ?? ""]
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

async function tenantIdsOf({
  input,
  organizationId,
}: {
  input: TaskInput;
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

function sharedPasswordOf({ environment }: { environment: TaskInput["environment"] }) {
  const file = environment.CLICKHOUSE_PASSWORD_FILE;
  return file ? readFileSync(file, "utf8").trim() : undefined;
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
  input: TaskInput;
  args: readonly string[];
}): Promise<OrganizationCopyReport> {
  const parsed = parseCopyOrganizationArguments(args);
  const sharedPassword = sharedPasswordOf({ environment: input.environment });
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
    request_timeout: COPY_REQUEST_TIMEOUT_MS,
  });
  const target = createClient({
    url: endpoints.targetUrl,
    request_timeout: COPY_REQUEST_TIMEOUT_MS,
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
