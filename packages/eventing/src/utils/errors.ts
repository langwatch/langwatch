import { wordsOfPath } from "@langwatch/observability";

export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** A schema's issues for a log line or a dead letter, without the keys a sender chose. */
export function mapValidationIssues(
  issues: readonly {
    path: readonly PropertyKey[];
    code: string;
    message: string;
  }[],
): { path: string; code: string; message: string }[] {
  return issues.map(({ path, code, message }) => ({
    path: path.length === 0 ? "" : wordsOfPath(path),
    code,
    message: code === "unrecognized_keys" ? "Unrecognized keys" : message,
  }));
}
