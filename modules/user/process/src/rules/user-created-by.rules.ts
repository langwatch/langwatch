import type { LedgerActor } from "@langwatch/authorization";

/**
 * The `User.createdBy` text for the actor a mint named (ADR-221 v11): a system actor's id as it
 * stands (`system:scim`), a person as `user:<id>`, and the bare type when the actor has no id.
 */
export function createdByOf({ actor }: { actor: LedgerActor }): string {
  if (actor.id === null) return actor.type;
  return actor.type === "user" ? `user:${actor.id}` : actor.id;
}
