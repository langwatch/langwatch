/**
 * Why an organization copy stopped, with no server's password in the message. Spec:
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

/** A copy that failed, and the table it failed in. */
export class CopyFailedError extends Error {
  readonly code = "copy_failed";

  constructor({ table, reason }: { table: string; reason: string }) {
    super(`Copying ${table} failed: ${reason}`);
    this.name = "CopyFailedError";
  }
}

/** A failed copy statement as an error naming the table, with the given password cut out. */
export function redactedCopyFailure({
  error,
  table,
  password,
}: {
  error: unknown;
  table: string;
  password: string;
}): CopyFailedError {
  const message = error instanceof Error ? error.message : String(error);
  const secrets = [password, literal({ value: password }).slice(1, -1)].filter(
    (value) => value !== "",
  );
  const safe = secrets.reduce((text, secret) => text.replaceAll(secret, "<redacted>"), message);
  return new CopyFailedError({ table, reason: safe });
}

/** A statement of a copy did not end within the time its caller gives each one. */
export class CopyCutShortError extends Error {
  constructor({ table, withinMs }: { table: string; withinMs: number }) {
    super(`an insert into ${table} did not end within ${withinMs / 1_000} s`);
    this.name = "CopyCutShortError";
  }
}
