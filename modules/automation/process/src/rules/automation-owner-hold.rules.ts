import type { AuditLogHistoryEntry } from "@langwatch/audit-log-contract";

/** The audited actions that write an automation; a pause, a test send and a delete save nothing. */
const SAVE_ACTIONS: ReadonlySet<string> = new Set([
  "automation.create",
  "automation.upsert",
  "automation.updateTriggerFilters",
]);

/** Ids a write is recorded under when no person made it: a key with no user, or the platform. */
const NOBODY = /^(svc_|apikey:|internal:|system|anonymous$)/;

/** The action a save of an evaluation's whole set of follow-up actions is audited as. */
export const SAVE_SET_ACTION = "automation.saveFollowUpActions";

/** Who saved an automation last; `unnamed` is a save on record that names no one person. */
export type LastSaver = Readonly<
  { kind: "person"; userId: string } | { kind: "unnamed" } | { kind: "unrecorded" }
>;

export const UNNAMED_SAVER: LastSaver = { kind: "unnamed" };

/** The saver an id on record stands for. */
export function saverOf(id: string | null): LastSaver {
  return id === null || NOBODY.test(id) ? UNNAMED_SAVER : { kind: "person", userId: id };
}

/** Whether an audited action wrote an automation, by itself or with its evaluation's set. */
export function isSave({ action }: Pick<AuditLogHistoryEntry, "action">): boolean {
  return SAVE_ACTIONS.has(action) || action === SAVE_SET_ACTION;
}

/**
 * Who the audit log says saved an automation last. `changes` name the automation, `sets` are the
 * saves of its evaluation's whole set of follow-up actions, which do not say which one they
 * changed: they answer only while everybody who could have made the last change is one person.
 */
export function lastSaverOnRecord({
  changes,
  sets,
  isCut,
}: {
  /** Newest first. */
  changes: readonly AuditLogHistoryEntry[];
  sets: readonly AuditLogHistoryEntry[];
  /** Older rows were left out, so finding no save among these does not say there was none. */
  isCut: boolean;
}): LastSaver {
  const change = changes.find(({ action }) => SAVE_ACTIONS.has(action));
  const later = sets.filter((set) => !change || set.createdAt > change.createdAt);
  const savers = new Set([...(change ? [change] : []), ...later].map(({ userId }) => userId));
  const [saver] = savers;
  if (saver === undefined) return isCut ? UNNAMED_SAVER : { kind: "unrecorded" };
  return savers.size === 1 ? saverOf(saver) : UNNAMED_SAVER;
}

/** An address as two of them are compared. */
export function comparableEmail(email: string): string {
  return email.trim().toLowerCase();
}
