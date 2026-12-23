import { SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  API_KEY_OWN_GRANT_COMMAND_PREFIX,
  BRAID_AUDIT_TARGET_KIND,
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_REVOKED_EVENT_TYPE,
  GRANT_SOURCE_BRAID,
  GRANT_ROLE_CHANGED_EVENT_TYPE,
  ROLE_DEFINED_EVENT_TYPE,
  ROLE_DELETED_EVENT_TYPE,
  ROLE_PERMISSIONS_CHANGED_EVENT_TYPE,
  STORED_PRINCIPAL_KIND,
} from "@langwatch/authz-contract";
import type { PriorEventsRead, TriggerContext } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";

import {
  type AuthzAuditTrailRepository,
  type AuthzAuditRow,
} from "../repositories/authz-audit-trail.repository.ts";
import type {
  AuthzLedgerReadRepository,
  LedgerStoredRole,
} from "../repositories/authz-ledger-read.repository.ts";
import { SYSTEM_API_KEY_ROLE_KIND } from "../repositories/eventing/eventing.authz-read.mapper.ts";
import { carriesViewerRight, extractCustomRoleId } from "../rules/viewer-right.rules.ts";
import type {
  AuthzGrantsEvent,
  RoleDefinedEvent,
  RolePermissionsChangedEvent,
} from "./authz-grant.events.ts";

const AUTHZ_AUDIT_ACTION_PREFIX = "authz.grants." as const;
const AUTHZ_AUDIT_VERBS = [
  "attach",
  "role_change",
  "revoke",
  "role_defined",
  "role_permissions_changed",
  "role_deleted",
] as const;
type AuthzAuditVerb = (typeof AUTHZ_AUDIT_VERBS)[number];

const AUTHZ_AUDIT_EVENT_TYPES = [
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_ROLE_CHANGED_EVENT_TYPE,
  GRANT_REVOKED_EVENT_TYPE,
  ROLE_DEFINED_EVENT_TYPE,
  ROLE_PERMISSIONS_CHANGED_EVENT_TYPE,
  ROLE_DELETED_EVENT_TYPE,
] as const;

type AuditableEventType = (typeof AUTHZ_AUDIT_EVENT_TYPES)[number];

const AUDIT_VERB_BY_EVENT_TYPE: Record<AuditableEventType, AuthzAuditVerb> = {
  [GRANT_ATTACHED_EVENT_TYPE]: "attach",
  [GRANT_ROLE_CHANGED_EVENT_TYPE]: "role_change",
  [GRANT_REVOKED_EVENT_TYPE]: "revoke",
  [ROLE_DEFINED_EVENT_TYPE]: "role_defined",
  [ROLE_PERMISSIONS_CHANGED_EVENT_TYPE]: "role_permissions_changed",
  [ROLE_DELETED_EVENT_TYPE]: "role_deleted",
};

const AUDIT_METADATA_FIELDS: Record<AuditableEventType, readonly string[]> = {
  // ADR-177: "condition" is a shared read's window, so an admin sees from when a project was read.
  [GRANT_ATTACHED_EVENT_TYPE]: [
    "grantId",
    "principal",
    "roleKey",
    "scope",
    "source",
    "legacyRole",
    "condition",
    "replacesGrantId",
  ],
  [GRANT_ROLE_CHANGED_EVENT_TYPE]: ["grantId", "from", "to"],
  [GRANT_REVOKED_EVENT_TYPE]: ["grantId", "selector", "reason"],
  [ROLE_DEFINED_EVENT_TYPE]: ["roleId", "name", "description", "permissions", "kind"],
  [ROLE_PERMISSIONS_CHANGED_EVENT_TYPE]: ["roleId", "permissions"],
  [ROLE_DELETED_EVENT_TYPE]: ["roleId"],
};

const NON_AUDITABLE_SOURCES = ["migration", "read-through-mint"] as const;
const AUTHZ_ENGINE_MIGRATION_ACTOR_ID = "system:authz-engine" as const;
const NON_AUDITABLE_ACTOR_IDS = new Set<string>([
  SYSTEM_ACTORS.migrationRunner,
  AUTHZ_ENGINE_MIGRATION_ACTOR_ID,
]);
const logger = createLogger("langwatch:authz:audit-trail");

class UnmappedAuthzAuditEventError extends Error {
  constructor(type: string) {
    super(`no audit verb is mapped for the authz grants event ${type}`);
    this.name = "UnmappedAuthzAuditEventError";
  }
}

function isAuditable(event: AuthzGrantsEvent): boolean {
  const { source, actor } = guardFields(event);
  if (source !== undefined && (NON_AUDITABLE_SOURCES as readonly string[]).includes(source)) {
    return false;
  }
  if (actor?.type === "system" && actor.id !== null && NON_AUDITABLE_ACTOR_IDS.has(actor.id)) {
    return false;
  }
  return true;
}

/**
 * An API key's own role definition and its grants, sent under its create's stable id, are audited
 * on their fact (the caller's idempotency key), as the event log keeps one: a retry appends again
 * under that key but a new event id, and writes no second row. An edit and others keep theirs.
 */
function rowId(event: AuthzGrantsEvent): string {
  if (!event.idempotencyKey || !isKeyedOnFact(event)) return `authz-evt-${event.id}`;
  return `authz-evt-${event.tenantId}:${event.aggregateId}:${event.idempotencyKey}`;
}

function isKeyedOnFact(event: AuthzGrantsEvent): boolean {
  if (!event.idempotencyKey?.startsWith(API_KEY_OWN_GRANT_COMMAND_PREFIX)) return false;
  if (event.type === ROLE_DEFINED_EVENT_TYPE) return event.data.kind === SYSTEM_API_KEY_ROLE_KIND;
  return event.type === GRANT_ATTACHED_EVENT_TYPE && event.data.principal.type === "apiKey";
}

/**
 * A row keyed on its fact is dated by the first append that wrote it (the insert keeps the first
 * row): its fixed business time can predate the write and land behind an export's settled
 * watermark. Others keep `occurredAt`. ADR-092.
 */
function auditedAtMs(event: AuthzGrantsEvent): number {
  return event.idempotencyKey && isKeyedOnFact(event) ? event.createdAt : event.occurredAt;
}

function toRow(event: AuthzGrantsEvent): AuthzAuditRow {
  const { actor } = guardFields(event);
  const verb = AUDIT_VERB_BY_EVENT_TYPE[event.type];
  if (verb === undefined) {
    logger.error(
      { eventType: event.type, eventId: event.id },
      "the authz audit trail has no verb for an event it subscribes to; no row was written",
    );
    throw new UnmappedAuthzAuditEventError(event.type);
  }
  return {
    id: rowId(event),
    createdAt: Temporal.Instant.fromEpochMilliseconds(auditedAtMs(event)),
    userId: actor?.type === "user" ? actor.id : null,
    organizationId: event.tenantId,
    action: `${AUTHZ_AUDIT_ACTION_PREFIX}${verb}`,
    metadata: metadata(event),
  };
}

function guardFields(event: AuthzGrantsEvent): {
  source?: string;
  actor?: { type: string; id: string | null };
} {
  return event.data as {
    source?: string;
    actor?: { type: string; id: string | null };
  };
}

function metadata(event: AuthzGrantsEvent): Record<string, unknown> {
  const data = event.data as Record<string, unknown>;
  const metadata: Record<string, unknown> = {};
  for (const field of AUDIT_METADATA_FIELDS[event.type] ?? []) {
    if (data[field] !== undefined) metadata[field] = data[field];
  }
  return metadata;
}

type BraidReads = Pick<AuthzLedgerReadRepository, "findBraids">;
/** What a row about the right to look inside personal projects reads back (ADR-272). */
export type ViewerRightReads = Pick<
  AuthzLedgerReadRepository,
  "findStoredGrant" | "findStoredRoles" | "findApiKeyName"
>;

interface EventingAuthzAuditAdapterOptions {
  store: AuthzAuditTrailRepository;
  /** ADR-201 §2: a revoked braid's projects and condition, read from authz's own projection. */
  braids?: BraidReads;
  /** Absent, no event is told apart as giving or taking that right. */
  viewerRights?: ViewerRightReads;
  /** This pipeline's own log, asked at delivery: it is handed over after the pipeline is built. */
  findEventsRead?: () => PriorEventsRead | undefined;
}

/**
 * ADR-201 §8: a braid's entry is filed under the braid and its owner, so its audit link finds it.
 * An attach says it is a braid's by its own source; a revoke names only the grant, so the braid
 * is read back from authz's projection, which also gives the entry both projects and the condition.
 */
async function withBraidTerms({
  row,
  event,
  braids,
}: {
  row: AuthzAuditRow;
  event: AuthzGrantsEvent;
  braids: BraidReads | undefined;
}): Promise<AuthzAuditRow> {
  if (event.type === GRANT_ATTACHED_EVENT_TYPE) {
    if (event.data.source !== GRANT_SOURCE_BRAID) return row;
    return braidRow({ row, grantId: event.data.grantId, ownerProjectId: event.data.scope.id });
  }
  if (event.type !== GRANT_REVOKED_EVENT_TYPE || !braids) return row;
  const [braid] = await braids.findBraids({
    organizationId: event.tenantId,
    grantId: event.data.grantId,
    includeRevoked: true,
  });
  if (!braid) return row;
  return braidRow({
    row,
    grantId: event.data.grantId,
    ownerProjectId: braid.ownerProjectId,
    terms: {
      principal: { type: "project", id: braid.readerProjectId },
      scope: { type: "PROJECT", id: braid.ownerProjectId },
      ...(braid.condition ? { condition: braid.condition } : {}),
    },
  });
}

function braidRow({
  row,
  grantId,
  ownerProjectId,
  terms = {},
}: {
  row: AuthzAuditRow;
  grantId: string;
  ownerProjectId: string;
  terms?: Record<string, unknown>;
}): AuthzAuditRow {
  return {
    ...row,
    projectId: ownerProjectId,
    targetKind: BRAID_AUDIT_TARGET_KIND,
    targetId: grantId,
    metadata: { ...row.metadata, ...terms },
  };
}

const SERVICE_KEY_ACTOR_PREFIX = "apikey:";

/** A person's organization-wide grant moving off one custom role and onto another, or none. */
type RoleMove = Readonly<{ userId: string; from?: string | undefined; to?: string | undefined }>;

/** Null for an event that moves no such grant: nothing else confers the right. */
async function findRoleMove({
  event,
  reads,
}: {
  event: AuthzGrantsEvent;
  reads: ViewerRightReads;
}): Promise<RoleMove | null> {
  if (event.type === GRANT_ATTACHED_EVENT_TYPE) {
    const { principal, scope, roleKey } = event.data;
    if (principal.type !== "user" || !principal.id || scope.type !== "ORGANIZATION") return null;
    return { userId: principal.id, to: extractCustomRoleId(roleKey) };
  }
  if (event.type !== GRANT_ROLE_CHANGED_EVENT_TYPE && event.type !== GRANT_REVOKED_EVENT_TYPE) {
    return null;
  }
  const grant = await reads.findStoredGrant({
    organizationId: event.tenantId,
    grantId: event.data.grantId,
  });
  if (!grant?.principalId || grant.principalType !== STORED_PRINCIPAL_KIND.user) return null;
  if (grant.scopeType !== "ORGANIZATION") return null;
  const { from, to } =
    event.type === GRANT_ROLE_CHANGED_EVENT_TYPE ? event.data : { from: grant.roleKey, to: null };
  return {
    userId: grant.principalId,
    from: extractCustomRoleId(from),
    to: extractCustomRoleId(to),
  };
}

/** Who moved it when no person did: the key by name, the directory sync, or the system actor. */
async function actingWithoutPerson({
  event,
  reads,
}: {
  event: AuthzGrantsEvent;
  reads: ViewerRightReads;
}): Promise<{ userId: string | null; named: Record<string, unknown> }> {
  const actorId = guardFields(event).actor?.id ?? null;
  if (!actorId?.startsWith(SERVICE_KEY_ACTOR_PREFIX)) {
    const by = actorId === SYSTEM_ACTORS.scim ? "directory sync" : (actorId ?? "system");
    return { userId: null, named: { by } };
  }
  const apiKeyId = actorId.slice(SERVICE_KEY_ACTOR_PREFIX.length);
  const apiKeyName = await reads.findApiKeyName({ organizationId: event.tenantId, apiKeyId });
  return { userId: actorId, named: { by: "API key", apiKeyId, apiKeyName } };
}

function isRoleContentEvent(
  event: unknown,
): event is RoleDefinedEvent | RolePermissionsChangedEvent {
  return (
    typeof event === "object" &&
    event !== null &&
    "type" in event &&
    (event.type === ROLE_DEFINED_EVENT_TYPE || event.type === ROLE_PERMISSIONS_CHANGED_EVENT_TYPE)
  );
}

/**
 * The role as its own events had it when this one happened; empty where they do not say. No order
 * is stored between events of one millisecond in two streams, so an edit made in this event's own
 * millisecond gives two readings, the role before it and after.
 */
async function findRoleReadings({
  roleId,
  event,
  readEvents,
}: {
  roleId: string;
  event: AuthzGrantsEvent;
  readEvents: PriorEventsRead;
}): Promise<LedgerStoredRole[]> {
  const history = await readEvents({
    tenantId: event.tenantId,
    aggregateId: roleId,
    accepts: isRoleContentEvent,
  });
  let role: LedgerStoredRole | undefined;
  let readings: LedgerStoredRole[] = [];
  for (const past of history.toSorted((a, b) => a.occurredAt - b.occurredAt)) {
    if (past.occurredAt > event.occurredAt) break;
    const { permissions } = past.data;
    if (past.type === ROLE_DEFINED_EVENT_TYPE) {
      role = { id: roleId, name: past.data.name, permissions };
    } else if (role) role = { ...role, permissions };
    if (role) readings = past.occurredAt === event.occurredAt ? [...readings, role] : [role];
  }
  return readings;
}

/** Each role's readings at the event, or the role as stored where its events do not say. */
async function findRolesAt({
  roleIds,
  event,
  reads,
  readEvents,
}: {
  roleIds: readonly string[];
  event: AuthzGrantsEvent;
  reads: ViewerRightReads;
  readEvents: PriorEventsRead | undefined;
}): Promise<Map<string, LedgerStoredRole[]>> {
  const stored = await reads.findStoredRoles({ organizationId: event.tenantId, roleIds });
  const readings = await Promise.all(
    stored.map(async (role): Promise<[string, LedgerStoredRole[]]> => {
      const read = readEvents ? await findRoleReadings({ roleId: role.id, event, readEvents }) : [];
      return [role.id, read.length > 0 ? read : [role]];
    }),
  );
  return new Map(readings);
}

/** The role in its newest reading with the right, and whether every reading has it. */
function rightIn(readings: readonly LedgerStoredRole[] = []): {
  role: LedgerStoredRole | undefined;
  isCertain: boolean;
} {
  const carrying = readings.filter(({ permissions }) => carriesViewerRight(permissions));
  return {
    role: carrying.at(-1),
    isCertain: carrying.length > 0 && carrying.length === readings.length,
  };
}

/**
 * ADR-272: giving or taking the right to look inside personal projects writes a row of its own,
 * beside the grant's. It reads the role as it was at the event, so an edit, a rename or a deletion
 * that follows changes no row. Where two readings differ, a row either calls for is written.
 */
async function findViewerRightRows({
  row,
  event,
  reads,
  readEvents,
}: {
  row: AuthzAuditRow;
  event: AuthzGrantsEvent;
  reads: ViewerRightReads;
  readEvents: PriorEventsRead | undefined;
}): Promise<AuthzAuditRow[]> {
  const move = await findRoleMove({ event, reads });
  const roleIds = [move?.from, move?.to].filter((id): id is string => Boolean(id));
  if (!move || roleIds.length === 0) return [];
  const roles = await findRolesAt({ roleIds, event, reads, readEvents });
  const to = rightIn(roles.get(move.to ?? ""));
  const from = rightIn(roles.get(move.from ?? ""));
  const moved = [
    ...(to.role && !from.isCertain ? [{ verb: "right_given", role: to.role }] : []),
    ...(from.role && !to.isCertain ? [{ verb: "right_taken", role: from.role }] : []),
  ];
  if (moved.length === 0) return [];
  const { userId, named } = row.userId
    ? { userId: row.userId, named: {} }
    : await actingWithoutPerson({ event, reads });
  return moved.map(({ verb, role }, index) => ({
    id: index === 0 ? `${row.id}:right` : `${row.id}:right:${verb}`,
    createdAt: row.createdAt,
    userId,
    organizationId: row.organizationId,
    action: `personal_project.${verb}`,
    targetKind: "user",
    targetId: move.userId,
    metadata: {
      grantId: row.metadata.grantId,
      roleId: role.id,
      roleName: role.name,
      ...(verb === "right_given" && userId === move.userId ? { selfGiven: true } : {}),
      ...named,
    },
  }));
}

/** Class-backed Eventing subscriber; replay never invokes event subscribers. */
export class EventingAuthzAuditAdapter {
  readonly events = AUTHZ_AUDIT_EVENT_TYPES;

  private constructor(private readonly options: EventingAuthzAuditAdapterOptions) {}

  static create(options: EventingAuthzAuditAdapterOptions): EventingAuthzAuditAdapter {
    return new EventingAuthzAuditAdapter(options);
  }

  when(event: AuthzGrantsEvent): boolean {
    return isAuditable(event);
  }

  async handler(event: AuthzGrantsEvent, _context?: TriggerContext<unknown>): Promise<void> {
    if (!isAuditable(event)) return;
    const row = toRow(event);
    const { store, braids, viewerRights, findEventsRead } = this.options;
    await store.insert(await withBraidTerms({ row, event, braids }));
    if (!viewerRights) return;
    const rightRows = await findViewerRightRows({
      row,
      event,
      reads: viewerRights,
      readEvents: findEventsRead?.(),
    });
    for (const right of rightRows) await store.insert(right);
  }
}
