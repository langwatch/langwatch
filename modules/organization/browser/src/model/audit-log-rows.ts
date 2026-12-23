/** How the audit feed reads its rows: a verb phrase per action, an actor per row, runs grouped. */

import { BRAID_AUDIT_TARGET_KIND } from "@langwatch/authz-contract";
import { formatInstant } from "@langwatch/design-system/describe-instant";
import type { EnrichedAuditLog } from "@langwatch/organization-contract";
import { format, isSameCalendarDay, subDays, type TimeInput, toEpochMs } from "@langwatch/time";

const PAST: Readonly<Record<string, string>> = {
  accept: "Accepted",
  add: "Added",
  approve: "Approved",
  archive: "Archived",
  assign: "Assigned",
  attach: "Attached",
  cancel: "Cancelled",
  change: "Changed",
  clear: "Cleared",
  connect: "Connected",
  copy: "Copied",
  create: "Created",
  deactivate: "Deactivated",
  define: "Defined",
  delete: "Deleted",
  detach: "Detached",
  disable: "Disabled",
  disconnect: "Disconnected",
  duplicate: "Duplicated",
  enable: "Enabled",
  export: "Exported",
  generate: "Generated",
  grant: "Granted",
  import: "Imported",
  install: "Installed",
  invite: "Invited",
  link: "Linked",
  move: "Moved",
  publish: "Published",
  reactivate: "Reactivated",
  regenerate: "Regenerated",
  reject: "Rejected",
  remove: "Removed",
  rename: "Renamed",
  reset: "Reset",
  restore: "Restored",
  revoke: "Revoked",
  rotate: "Rotated",
  run: "Ran",
  save: "Saved",
  send: "Sent",
  set: "Set",
  start: "Started",
  stop: "Stopped",
  sync: "Synced",
  toggle: "Toggled",
  unassign: "Unassigned",
  unlink: "Unlinked",
  update: "Updated",
  upsert: "Saved",
  verify: "Verified",
};

/** `modelProvider` and `role_defined` alike, as lower-case words. */
function words(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

const IRREGULAR_PARTICIPLES: ReadonlySet<string> = new Set(["set"]);

function isParticiple(word: string): boolean {
  return word.endsWith("ed") || IRREGULAR_PARTICIPLES.has(word);
}

function singular(word: string): string {
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

function sentence(parts: string[]): string {
  const text = parts.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Actions whose slug reads poorly as words: looks, LangWatch staff and operator access. */
const NAMED_ACTIONS: Readonly<Record<string, string>> = {
  "staffAccess.approved": "Approved LangWatch staff access",
  "staffAccess.write": "Made a change as LangWatch staff",
  "staffAccess.revoked": "Revoked LangWatch staff access",
  "staffAccess.expired": "LangWatch staff access ended",
  "staffAccess.orgCopy": "LangWatch staff started an organization setup copy",
  "staffAccess.orgCopyPlanned": "LangWatch staff planned an organization setup copy",
  "staffAccess.orgCopyStopped": "LangWatch staff organization setup copy stopped",
  "personal_project.view": "Looked inside a personal project",
  "personal_project.right_given": "Gave the right to look inside personal projects",
  "personal_project.right_taken": "Took away the right to look inside personal projects",
  "overseerAccess.request": "Requested overseer access",
  "admin/impersonate": "Started impersonating a member",
  "admin/impersonate.stop": "Stopped impersonating a member",
  "admin/impersonate.expired": "Impersonation ended",
};

/**
 * `authz.grants.attach` reads "Attached grant", `gateway.budget.created` "Created budget".
 * An action whose last segment is no known verb reads as its words, so nothing is invented.
 */
export function auditActionPhrase(action: string): string {
  const named = NAMED_ACTIONS[action];
  if (named) return named;
  const segments = action.split(".").filter(Boolean);
  const verbWords = words(segments.at(-1) ?? action);
  const noun = words(segments.at(-2) ?? "").map((word, index, all) =>
    index === all.length - 1 ? singular(word) : word,
  );
  const [first = "", ...rest] = verbWords;
  const last = verbWords.at(-1) ?? "";
  const past = PAST[first];
  // `stop_requested` names a thing already in the past: "Stop requested", not "Stopped requested".
  if (past && rest.length > 0 && isParticiple(last)) return sentence(verbWords);
  if (past) return sentence([past, ...(rest.length > 0 ? rest : noun)]);

  if (verbWords.length > 1 && last.endsWith("ed")) {
    return sentence([last, ...verbWords.slice(0, -1)]);
  }
  if (verbWords.length === 1 && last.endsWith("ed")) return sentence([last, ...noun]);
  return sentence([...noun, ...verbWords]);
}

/** The two verbs a braid's grant records (`authz.grants.attach`, `.revoke`), as the braid's own. */
const BRAID_PHRASES: Readonly<Record<string, string>> = {
  attach: "Created braid",
  revoke: "Removed braid",
};

/** An entry's phrase: its own for a braid and a look over several, else `auditActionPhrase`. */
export function auditEntryPhrase({
  action,
  targetKind,
  projectCount = 1,
}: {
  action: string;
  targetKind: string | null | undefined;
  projectCount?: number;
}): string {
  if (action === "personal_project.view" && projectCount > 1) {
    return "Looked inside personal projects";
  }
  if (targetKind === BRAID_AUDIT_TARGET_KIND) {
    const phrase = BRAID_PHRASES[action.split(".").at(-1) ?? ""];
    if (phrase) return phrase;
  }
  return auditActionPhrase(action);
}

/** Rows that always name a person: who got, or lost, the right to look (ADR-272). */
const PERSON_TARGET_ACTIONS: ReadonlySet<string> = new Set([
  "personal_project.right_given",
  "personal_project.right_taken",
]);

/** The name of what an entry is about, or null where only its id is known. */
export function auditTargetName({
  action,
  targetName,
}: Pick<EnrichedAuditLog, "action"> & { targetName?: string | null }): string | null {
  if (targetName) return targetName;
  return PERSON_TARGET_ACTIONS.has(action) ? "Someone no longer here" : null;
}

/** The line under an entry's phrase: a braid by its owner project, never its grant id. */
export type AuditTargetLine = { kind: "words"; text: string } | { kind: "id"; id: string } | null;

export function auditTargetLine({
  action = "",
  targetKind,
  targetId,
  targetName = null,
  projectName,
}: {
  action?: string;
  targetKind: string | null | undefined;
  targetId: string | null | undefined;
  targetName?: string | null;
  projectName: string | null;
}): AuditTargetLine {
  if (targetKind === BRAID_AUDIT_TARGET_KIND) {
    return { kind: "words", text: projectName ? `Braid owned by ${projectName}` : "Braid" };
  }
  const name = auditTargetName({ action, targetName });
  if (name) return { kind: "words", text: name };
  return targetId ? { kind: "id", id: targetId } : null;
}

/** What the page and the CSV say in place of the details of a closed personal project. */
export const AUDIT_DETAILS_HIDDEN =
  "This is a personal project. Its details, including any error, are shown only to its owner.";

/** Whether the action failed: by its error, or by the mark a row whose error is hidden carries. */
export function hasAuditActionFailed({
  error,
  hasFailed,
}: Pick<EnrichedAuditLog, "error" | "hasFailed">): boolean {
  return Boolean(error) || hasFailed === true;
}

type ActorFields = Pick<
  EnrichedAuditLog,
  "userId" | "user" | "actorUserId" | "actorUser" | "apiKeyId"
> &
  Partial<Pick<EnrichedAuditLog, "staffAccess">> & {
    action?: string;
    args?: unknown;
  };
type Person = { id: string; name: string; email: string | null };

/**
 * Who a row names: a person (maybe through their key), an operator as someone or as themselves,
 * LangWatch staff through an approved agent session, a key, the system.
 */
export type AuditActor =
  | ({ kind: "user"; viaKeyId: string | null } & Person)
  | { kind: "apiKey"; id: string }
  | { kind: "impersonation"; operator: Person; subject: Person }
  | ({ kind: "operator"; reason: string | null } & Person)
  | {
      kind: "staff";
      principal: string;
      approvedBy: string | null;
      revokedBy: string | null;
      reason: string | null;
    }
  | { kind: "unresolved"; id: string }
  | { kind: "anonymous" }
  | { kind: "system" };

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

type StaffPerson = { id: string; name?: string | null; email?: string | null } | null | undefined;

/**
 * How a staff row names an operator: from its metadata, else from whichever of the row's own
 * user columns holds that id. The row's actor is whoever ended it, never the approver as such.
 */
function staffPersonLabel({ who, log }: { who: StaffPerson; log: ActorFields }): string | null {
  if (!who) return null;
  const recorded = text(who.email) ?? text(who.name);
  if (recorded) return recorded;
  const resolved = [log.actorUser, log.user].find((user) => user?.id === who.id);
  return resolved?.email ?? resolved?.name ?? null;
}

/** A staff access row (ADR-202): its principal and reason, who approved it and who revoked it. */
function staffActor(log: ActorFields): AuditActor | null {
  if (!log.staffAccess) return null;
  return {
    kind: "staff",
    principal: log.staffAccess.principal,
    approvedBy: staffPersonLabel({ who: log.staffAccess.approvedBy, log }),
    revokedBy: staffPersonLabel({ who: log.staffAccess.revokedBy, log }),
    reason: text(log.staffAccess.reason),
  };
}

function person(
  user: { id: string; name: string | null; email: string | null } | null,
  id: string,
): Person {
  return { id, name: user?.name ?? user?.email ?? "Unknown user", email: user?.email ?? null };
}

export function auditActor(log: ActorFields): AuditActor {
  const staff = staffActor(log);
  if (staff) return staff;
  if (log.actorUserId && log.userId && log.actorUserId !== log.userId) {
    return {
      kind: "impersonation",
      operator: person(log.actorUser, log.actorUserId),
      subject: person(log.user, log.userId),
    };
  }
  // An operator starting an impersonation acts as themselves; the customer reads who and why.
  if (log.user && (log.action ?? "").startsWith("admin/impersonate")) {
    return {
      kind: "operator",
      reason: text(record(log.args).reason),
      ...person(log.user, log.user.id),
    };
  }
  if (log.user) {
    return { kind: "user", viaKeyId: log.apiKeyId ?? null, ...person(log.user, log.user.id) };
  }
  if (!log.userId) return { kind: "system" };
  if (log.apiKeyId && log.userId.startsWith("apikey:")) return { kind: "apiKey", id: log.apiKeyId };
  // The REST door records a caller it could not identify under this literal.
  if (log.userId === "anonymous") return { kind: "anonymous" };
  return { kind: "unresolved", id: log.userId };
}

type RunFields = Pick<
  EnrichedAuditLog,
  | "id"
  | "userId"
  | "actorUserId"
  | "action"
  | "targetKind"
  | "targetId"
  | "targetName"
  | "projectId"
  | "error"
  | "hasFailed"
  | "source"
> &
  Partial<Pick<EnrichedAuditLog, "projects" | "apiKeyId">>;

/** One feed entry: consecutive entries by the same actor doing the same thing, newest first. */
export type AuditRun<T> = { id: string; entries: [T, ...T[]] };

function runKey(log: RunFields): string {
  return JSON.stringify([
    log.userId,
    log.actorUserId,
    log.apiKeyId ?? null,
    log.action,
    log.targetKind,
    log.targetId,
    log.targetName,
    log.projectId,
    log.projects?.map(({ id }) => id),
    log.error,
    hasAuditActionFailed(log),
    log.source,
  ]);
}

/** Folds back-to-back identical events into one run, so a burst of ten reads as "10 events". */
export function groupAuditRuns<T extends RunFields>(rows: readonly T[]): AuditRun<T>[] {
  const runs: AuditRun<T>[] = [];
  let previousKey: string | undefined;
  for (const row of rows) {
    const key = runKey(row);
    const current = runs.at(-1);
    if (current && key === previousKey) current.entries.push(row);
    else runs.push({ id: row.id, entries: [row] });
    previousKey = key;
  }
  return runs;
}

/** The feed's day heading: "Today", "Yesterday", else "Oct 8" (with the year when not this one). */
export function auditDayLabel({ at, now }: { at: TimeInput; now: TimeInput }): string {
  if (isSameCalendarDay(at, now)) return "Today";
  if (isSameCalendarDay(at, subDays(now, 1))) return "Yesterday";
  return format(at, "yyyy") === format(now, "yyyy")
    ? format(at, "MMM d")
    : format(at, "MMM d, yyyy");
}

/** A browser's pattern captures its major version; a tool's carries none. */
const BROWSERS: readonly [RegExp, string][] = [
  [/Edg\/(\d+)/, "Edge"],
  [/OPR\/(\d+)/, "Opera"],
  [/Firefox\/(\d+)/, "Firefox"],
  [/Chrome\/(\d+)/, "Chrome"],
  [/Version\/(\d+)[\d.]*.*Safari\//, "Safari"],
  [/^curl\//, "curl"],
  [/python-requests|python-httpx|aiohttp/, "Python"],
  [/Go-http-client/, "Go"],
  [/node|undici/i, "Node.js"],
];

const SYSTEMS: readonly [RegExp, string][] = [
  [/iPhone|iPad/, "iOS"],
  [/Android/, "Android"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Windows/, "Windows"],
  [/Linux/, "Linux"],
];

/** "Chrome 129 on macOS" from a stored user agent; the first token when nothing is recognised. */
export function auditClient(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const browser = BROWSERS.flatMap(([pattern, name]) => {
    const match = pattern.exec(userAgent);
    if (!match) return [];
    return [match[1] ? `${name} ${match[1]}` : name];
  })[0];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? userAgent.split(/[\s/]/)[0] ?? null;
}

export type AuditChange = { field: string; from: string; to: string };

function shortValue(value: unknown): string {
  if (value === undefined || value === null) return "none";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** Top-level fields a before/after pair changed: the first `limit` spelled out, others counted. */
export function auditChangeSummary({
  before,
  after,
  limit = 2,
}: {
  before: unknown;
  after: unknown;
  limit?: number;
}): { changes: AuditChange[]; more: number } {
  const was = record(before);
  const now = record(after);
  const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(
    (key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]),
  );
  return {
    changes: changed.slice(0, limit).map((key) => ({
      field: words(key).join(" "),
      from: shortValue(was[key]),
      to: shortValue(now[key]),
    })),
    more: Math.max(0, changed.length - limit),
  };
}

export type AuditFeedDay<T> = { label: string; heading: string; runs: AuditRun<T>[] };

/** "Today · 10 Oct 2026" for the two relative days, else the date alone; in the reader's locale. */
export function auditDayHeading({
  at,
  now,
  locale,
}: {
  at: TimeInput;
  now: TimeInput;
  /** The reader's by default. */
  locale?: string;
}): string {
  const label = auditDayLabel({ at, now });
  const full = formatInstant({ epochMs: toEpochMs(at), display: "date", locale });
  return label === "Today" || label === "Yesterday" ? `${label} · ${full}` : full;
}

/**
 * Rows split by day first, then folded into runs within each day, so a run never
 * straddles midnight. Newest first, in the order the rows came.
 */
export function auditFeedDays<T extends RunFields & { createdAt: TimeInput }>({
  rows,
  now,
}: {
  rows: readonly T[];
  now: TimeInput;
}): AuditFeedDay<T>[] {
  const days: { label: string; heading: string; rows: T[] }[] = [];
  for (const row of rows) {
    const label = auditDayLabel({ at: row.createdAt, now });
    const day = days.at(-1);
    if (day?.label === label) day.rows.push(row);
    else days.push({ label, heading: auditDayHeading({ at: row.createdAt, now }), rows: [row] });
  }
  return days.map(({ label, heading, rows: dayRows }) => ({
    label,
    heading,
    runs: groupAuditRuns(dayRows),
  }));
}
