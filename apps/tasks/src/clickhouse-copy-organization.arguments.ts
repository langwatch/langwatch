import { parseArgs } from "node:util";

import { Temporal } from "@langwatch/time";

/** Which way the rows go: from shared to the organization's own server, or back to shared. */
export type CopyDirection = "out" | "back";

const USAGE: Record<CopyDirection, string> = {
  out: "clickhouse-copy-organization --org <organizationId> --label <label> [--dry-run=false] [--since <ISO time>] [--until <ISO time>] [--exclude <table,table>]",
  back: "clickhouse-copy-organization-back --org <organizationId> --label <label> [--dry-run=false] [--replace-existing] [--since <ISO time>] [--until <ISO time>] [--exclude <table,table>]",
};

export interface CopyOrganizationArguments {
  organizationId: string;
  label: string;
  dryRun: boolean;
  since: string | undefined;
  until: string | undefined;
  excluded: string[];
  /** Back only: delete the organization's rows on shared before a full copy. */
  replaceExisting: boolean;
}

/** A flag combination the copy refuses, named by a stable code. */
export class CopyOrganizationArgumentError extends Error {
  constructor(
    readonly code: "replace_existing_with_window",
    message: string,
  ) {
    super(message);
    this.name = "CopyOrganizationArgumentError";
  }
}

function isoOrUndefined({ value, flag }: { value: string | undefined; flag: string }) {
  if (value === undefined) return undefined;
  try {
    return Temporal.Instant.from(value).toString();
  } catch {
    throw new Error(`${flag} is not an ISO time with a zone: ${value}`);
  }
}

/**
 * The copy task's flags. `--dry-run` is on unless it is given as `false`. `--replace-existing`
 * belongs to the copy back and takes no window, since it deletes the organization's rows first.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
export function parseCopyOrganizationArguments(
  args: readonly string[],
  { direction = "out" }: { direction?: CopyDirection } = {},
): CopyOrganizationArguments {
  const usage = USAGE[direction];
  const { values } = parseArgs({
    args: [...args],
    options: {
      org: { type: "string" },
      label: { type: "string" },
      "dry-run": { type: "string", default: "true" },
      since: { type: "string" },
      until: { type: "string" },
      exclude: { type: "string" },
      ...(direction === "back" ? { "replace-existing": { type: "boolean" as const } } : {}),
    },
    strict: true,
  });
  if (values.org === undefined || values.label === undefined) throw new Error(`Usage: ${usage}`);
  if (values["dry-run"] !== "true" && values["dry-run"] !== "false") {
    throw new Error(`--dry-run takes true or false. Usage: ${usage}`);
  }
  const replaceExisting = values["replace-existing"] === true;
  if (replaceExisting && (values.since !== undefined || values.until !== undefined)) {
    throw new CopyOrganizationArgumentError(
      "replace_existing_with_window",
      `--replace-existing deletes every row of the organization first, so it takes no --since or --until. Usage: ${usage}`,
    );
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
    replaceExisting,
  };
}
