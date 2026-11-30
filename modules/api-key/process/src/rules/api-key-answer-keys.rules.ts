import { createHash } from "node:crypto";

/** The hex SHA-256 of a presented token: what a held answer is keyed and checked by. */
export function tokenHash({ token }: { token: string }): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Where the resolver holds a legacy project key's answer. */
export function legacyAnswerKey({ token }: { token: string }): string {
  return `legacy:${tokenHash({ token })}`;
}
