/**
 * Why an organization copy stopped, with the source password never in the message. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { OrganizationCopyReport } from "./organization-copy.report.ts";
import { literal } from "./organization-copy.sql.ts";

export class OrganizationCopyRefusedError extends Error {
  constructor(readonly report: OrganizationCopyReport) {
    super(`The organization copy was refused: ${report.refusals.join("; ")}`);
    this.name = "OrganizationCopyRefusedError";
  }
}

export class OrganizationCopyShortfallError extends Error {
  constructor(readonly report: OrganizationCopyReport) {
    super(`The target holds fewer rows than the source in: ${report.shortfalls.join(", ")}`);
    this.name = "OrganizationCopyShortfallError";
  }
}

/** A failed copy statement as an error naming the table, with the source password cut out. */
export function redactedCopyFailure({
  error,
  table,
  password,
}: {
  error: unknown;
  table: string;
  password: string;
}): Error {
  const message = error instanceof Error ? error.message : String(error);
  const secrets = [password, literal({ value: password }).slice(1, -1)].filter(
    (value) => value !== "",
  );
  const safe = secrets.reduce((text, secret) => text.replaceAll(secret, "<redacted>"), message);
  return new Error(`Copying ${table} failed: ${safe}`);
}
