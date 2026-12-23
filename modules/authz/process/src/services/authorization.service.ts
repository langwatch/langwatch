/**
 * ADR-177 block B / ADR-166: the door's minter. `authorize` evaluates one permission on one
 * project for one principal and mints the sealed proof every trace read below the door carries
 * by hand; nothing below it evaluates permissions again.
 */
import {
  AccessNotGrantedError,
  type Actor,
  type AuthzPermission,
  type Authorization,
  type AuthorizationCondition,
  type AuthorizationGrant,
  type AuthorizationPurpose,
  BRAID_CONDITION_EVERY_SPAN,
  type GrantCondition,
  sealAuthorization,
  ProjectNotFoundError,
  SPAN_BRAID_PERMISSION,
} from "@langwatch/authorization";
import {
  type AuthzPrincipalRef,
  builtinRoleGrants,
  PROJECT_READER_ROLE_KEY,
} from "@langwatch/authz-contract";
import { nowInstant, Temporal } from "@langwatch/time";

import type { AuthzReadRepository, SharedReadRow } from "../repositories/authz-read.repository.ts";
import type { AuthzCollectorService } from "./authz-collector.service.ts";
import type {
  AuthzPersonalProjectLookService,
  OpenedPlace,
} from "./authz-personal-project-look.service.ts";
import type {
  AuthzPersonalProjectsService,
  JudgedPersonalProject,
  JudgedPersonalProjects,
} from "./authz-personal-projects.service.ts";
import type { AuthzService } from "./authz.service.ts";

/** A proof never outlives this, whatever the grants say: the ceiling on
 *  how stale a route's view of access may be. */
export const AUTHORIZATION_MAX_AGE_MS = 5 * 60 * 1000;

/** ADR-201 §8: a proof carrying a braid lives at most this, so a removal shows within it. */
export const BRAID_REVOCATION_BOUND_MS = 30_000;

/** How long a project's organisation is remembered for internal mints: it
 *  bounds how stale a remembered scope may be, for a project that has since
 *  been deleted. */
const INTERNAL_SCOPE_CACHE_MS = 60 * 1000;

/** Bounds the internal-mint scope cache's memory; the oldest entry goes
 *  first. */
export const INTERNAL_SCOPE_CACHE_MAX_ENTRIES = 5_000;

/** Absolute ceiling on a cached shared-read lookup, epoch agreement or not, the same as the
 *  engine's snapshot cache: a wedged epoch store cannot pin a revoked read past it. */
const SHARED_READS_CACHE_MAX_AGE_MS = 30_000;

/** Bounds the cache's memory; the oldest entry goes first. */
const SHARED_READS_CACHE_MAX_ENTRIES = 5_000;

type AuthorizationServiceDeps = {
  authz: Pick<AuthzService, "effectivePermissions">;
  collector: Pick<AuthzCollectorService, "findScopeRef">;
  sharedReads: Pick<AuthzReadRepository, "findLiveSharedReads">;
  /** The rule on personal projects (ADR-272): what a proof leaves out, and what it records. */
  personalProjects: Pick<AuthzPersonalProjectsService, "judgeEach">;
  looks: Pick<AuthzPersonalProjectLookService, "record">;
  /** The organisation's authz epoch, bumped on every grant write, or null when nothing may be
   *  cached. With none wired, or the flag off, every mint reads the ledger. */
  epochReader?: (input: { organizationId: string }) => Promise<number | null>;
  cacheEnabled?: () => boolean;
  now?: () => number;
};

type SharedReadsEntry = {
  epoch: number;
  rows: SharedReadRow[];
  storedAt: number;
};

/** The reader's shared reads and when they were read from the ledger, cached or not. */
type SharedReadsSnapshot = { rows: SharedReadRow[]; readAt: number };

/** The door: evaluates a route's permission and mints the sealed proof its
 *  reads carry, with one shared grant per project shared with the caller's. */
export class AuthorizationService {
  static create(deps: AuthorizationServiceDeps): AuthorizationService {
    return new AuthorizationService(deps);
  }

  private readonly internalScopes = new Map<string, { organizationId: string; until: number }>();
  private readonly sharedReadsCache = new Map<string, SharedReadsEntry>();

  private constructor(private readonly deps: AuthorizationServiceDeps) {}

  /**
   * The proof for platform code reading on its own behalf (a projection folding a trace). No
   * permission is evaluated; the proof fences the read to the one project the caller named. The
   * own grant carries only the permission asked for, and there is never a shared grant.
   */
  async authorizeInternal({
    actor,
    projectId,
    permission,
    purpose,
  }: {
    actor: Extract<Actor, { type: "internal" | "system" }>;
    projectId: string;
    permission: AuthzPermission;
    purpose: AuthorizationPurpose;
  }): Promise<Authorization> {
    const now = this.now();
    const organizationId = await this.organizationOf({ projectId, now });
    if (organizationId === undefined) throw new ProjectNotFoundError(projectId);
    return sealAuthorization({
      actor,
      principal:
        actor.type === "system"
          ? { type: "system", name: actor.name }
          : { type: "internal", codePath: actor.codePath },
      scope: { organizationId },
      grants: [{ projectId, permissions: [permission], via: [], kind: "own" }],
      expiresAt: now + AUTHORIZATION_MAX_AGE_MS,
      purpose,
    });
  }

  private now(): number {
    return this.deps.now?.() ?? nowInstant().epochMilliseconds;
  }

  private async organizationOf({
    projectId,
    now,
  }: {
    projectId: string;
    now: number;
  }): Promise<string | undefined> {
    const cached = this.internalScopes.get(projectId);
    if (cached !== undefined && cached.until > now) return cached.organizationId;
    const scopeRef = await this.deps.collector.findScopeRef({ projectId });
    if (scopeRef?.type !== "project") return undefined;
    this.internalScopes.delete(projectId);
    if (this.internalScopes.size >= INTERNAL_SCOPE_CACHE_MAX_ENTRIES) {
      const oldest = this.internalScopes.keys().next().value;
      if (oldest !== undefined) this.internalScopes.delete(oldest);
    }
    this.internalScopes.set(projectId, {
      organizationId: scopeRef.organizationId,
      until: now + INTERNAL_SCOPE_CACHE_MS,
    });
    return scopeRef.organizationId;
  }

  /**
   * One route call's proof: the own grant carries the caller's effective set, each shared grant the
   * one permission project-reader confers. What it opens inside personal projects is recorded
   * first. An unknown project and a denied permission both read as not granted, never saying which.
   */
  async authorize({
    actor,
    principal,
    permission,
    scope,
    purpose,
    apiKeyId,
  }: {
    actor: Actor;
    principal: AuthzPrincipalRef;
    permission: AuthzPermission;
    scope: { projectId: string };
    purpose: AuthorizationPurpose;
    /** The key the principal's request came in on: a key opens no more than it could by itself. */
    apiKeyId?: string | undefined;
  }): Promise<Authorization> {
    const { authz, collector } = this.deps;
    const now = this.now();

    const scopeRef = await collector.findScopeRef({
      projectId: scope.projectId,
    });
    if (scopeRef?.type !== "project") {
      throw new AccessNotGrantedError(permission);
    }
    // One engine pass: the effective set decides the permission asked for
    // and is what the own grant carries, so the door does not evaluate the
    // same grants twice per request.
    const permissions = await authz.effectivePermissions({
      principal,
      scope: scopeRef,
    });
    if (!permissions.includes(permission)) {
      throw new AccessNotGrantedError(permission);
    }
    const own: AuthorizationGrant = {
      projectId: scope.projectId,
      permissions,
      via: [],
      kind: "own",
    };

    const sharedPermitted = builtinRoleGrants({
      role: PROJECT_READER_ROLE_KEY,
      permission,
    });
    const snapshot = sharedPermitted
      ? await this.liveSharedReads({
          organizationId: scopeRef.organizationId,
          readerProjectId: scope.projectId,
          now,
        })
      : { rows: [], readAt: now };
    const asker: AuthzPrincipalRef = apiKeyId ? { type: "apiKey", id: apiKeyId } : principal;
    const judged = await this.deps.personalProjects.judgeEach({
      organizationId: scopeRef.organizationId,
      projectIds: [
        ...(scopeRef.isPersonal === false ? [] : [scope.projectId]),
        ...new Set(snapshot.rows.map((row) => row.memberProjectId)),
      ],
      principal: asker,
      permission,
    });
    const { shared, expiresAt } = sharedGrantsFrom({
      ...snapshot,
      closedGrantIds: closedGrantIdsAmong({ rows: snapshot.rows, judged }),
      readerProjectId: scope.projectId,
      permission,
      now,
    });
    await this.deps.looks.record({
      principal: asker,
      keyOrigin: judged.keyOrigin,
      organizationId: scopeRef.organizationId,
      permission,
      isOpen: judged.isOpen,
      opened: openedByProof({ judged, own, shared }),
      impersonatorId: actor.type === "user" ? (actor.impersonatorId ?? null) : null,
    });

    return sealAuthorization({
      actor,
      principal: proofPrincipal(principal),
      scope: { organizationId: scopeRef.organizationId },
      grants: [own, ...shared],
      expiresAt,
      purpose,
    });
  }

  /**
   * The reader's live shared reads, cached per organisation epoch (ADR-177, Consequences). The
   * epoch is read before the rows, so a write landing between the two bumps it past the entry.
   * `readAt` is when the rows were read, which bounds a braid's proof (ADR-201 §8), never the mint.
   */
  private async liveSharedReads({
    organizationId,
    readerProjectId,
    now,
  }: {
    organizationId: string;
    readerProjectId: string;
    now: number;
  }): Promise<SharedReadsSnapshot> {
    const { epochReader, cacheEnabled, sharedReads } = this.deps;
    const epoch =
      epochReader && cacheEnabled?.() === true ? await epochReader({ organizationId }) : null;
    if (epoch === null) {
      const rows = await sharedReads.findLiveSharedReads({
        organizationId,
        readerProjectId,
      });
      return { rows, readAt: now };
    }
    const key = `${organizationId}:${readerProjectId}`;
    const cached = this.sharedReadsCache.get(key);
    if (
      cached !== undefined &&
      cached.epoch === epoch &&
      now - cached.storedAt < SHARED_READS_CACHE_MAX_AGE_MS
    ) {
      return { rows: cached.rows, readAt: cached.storedAt };
    }
    const rows = await sharedReads.findLiveSharedReads({
      organizationId,
      readerProjectId,
    });
    this.sharedReadsCache.delete(key);
    if (this.sharedReadsCache.size >= SHARED_READS_CACHE_MAX_ENTRIES) {
      const oldest = this.sharedReadsCache.keys().next().value;
      if (oldest !== undefined) this.sharedReadsCache.delete(oldest);
    }
    this.sharedReadsCache.set(key, { epoch, rows, storedAt: now });
    return { rows, readAt: now };
  }
}

/**
 * The rows out of a personal project that a proof leaves out while overseer access is off: a
 * braid its owner did not make, whoever reads, and a member the reader could not open by itself.
 */
function closedGrantIdsAmong({
  rows,
  judged,
}: {
  rows: readonly SharedReadRow[];
  judged: JudgedPersonalProjects;
}): ReadonlySet<string> {
  if (judged.isOpen) return new Set();
  const personal = new Map(judged.projects.map((project) => [project.projectId, project]));
  return new Set(
    rows.flatMap((row) => {
      const project = personal.get(row.memberProjectId);
      return project && isClosedRow({ row, project }) ? [row.grantId] : [];
    }),
  );
}

function isClosedRow({
  row,
  project: { access, ownerUserId },
}: {
  row: SharedReadRow;
  project: JudgedPersonalProject;
}): boolean {
  const isMember = row.condition !== "unreadable" && row.condition.type !== "span";
  if (isMember) return access === "closed";
  return ownerUserId === null || row.createdByUserId !== ownerUserId;
}

/** The personal projects a proof opens. A braid is not among them: its spans have their own row. */
function openedByProof({
  judged,
  own,
  shared,
}: {
  judged: JudgedPersonalProjects;
  own: AuthorizationGrant;
  shared: readonly AuthorizationGrant[];
}): OpenedPlace[] {
  const members = new Set(
    shared.flatMap(({ projectId, condition }) => (condition?.type === "span" ? [] : [projectId])),
  );
  return judged.projects.flatMap(({ projectId, ownerUserId, access, look }): OpenedPlace[] => {
    const place = { type: "project", id: projectId } as const;
    if (projectId === own.projectId) return look ? [{ ...place, ...look }] : [];
    // An aggregate opens its members by its own grant, so what the reader is decides, not the
    // grants they hold there; what grants alone open is no look.
    if (!members.has(projectId) || access === "closed" || access === "grant") return [];
    return [{ ...place, ownerUserId, because: access }];
  });
}

/**
 * One shared grant per applicable row, and the earliest expiry under the ceiling. Left out: a where
 * clause, an expired grant, the reader naming itself, a replaced braid (ADR-201 §2), one read
 * longer ago than the bound (§8), and one out of a closed personal project (ADR-272).
 */
function sharedGrantsFrom({
  rows,
  readAt,
  closedGrantIds,
  readerProjectId,
  permission,
  now,
}: {
  rows: SharedReadRow[];
  readAt: number;
  closedGrantIds: ReadonlySet<string>;
  readerProjectId: string;
  permission: AuthzPermission;
  now: number;
}): { shared: AuthorizationGrant[]; expiresAt: number } {
  const shared: AuthorizationGrant[] = [];
  let expiresAt = now + AUTHORIZATION_MAX_AGE_MS;
  const replaced = new Set(rows.map((row) => row.replacesGrantId));
  for (const row of rows.filter(({ grantId }) => !closedGrantIds.has(grantId))) {
    const applied = appliedRow({ row, replaced, readerProjectId, readAt, now });
    if (applied === "not_applicable") continue;
    // A braid carries its own permission alone, which only the span read accepts (ADR-201 §3).
    shared.push({
      projectId: row.memberProjectId,
      permissions: applied.isBraid ? [SPAN_BRAID_PERMISSION] : [permission],
      via: [row.grantId],
      kind: "shared",
      condition: applied.condition,
    });
    expiresAt = Math.min(expiresAt, applied.until);
  }
  return { shared, expiresAt };
}

/** A row's proof condition and the latest a proof may carry it, when it applies at all. */
function appliedRow({
  row,
  replaced,
  readerProjectId,
  readAt,
  now,
}: {
  row: SharedReadRow;
  replaced: ReadonlySet<SharedReadRow["replacesGrantId"]>;
  readerProjectId: string;
  readAt: number;
  now: number;
}): { condition: AuthorizationCondition; isBraid: boolean; until: number } | "not_applicable" {
  const condition =
    row.condition === "unreadable" ? "not_applicable" : proofCondition(row.condition);
  const expiry = row.expiresAt?.epochMilliseconds ?? Number.POSITIVE_INFINITY;
  if (condition === "not_applicable" || expiry <= now) return "not_applicable";
  if (replaced.has(row.grantId) || row.memberProjectId === readerProjectId) return "not_applicable";
  // Bounded from the ledger read, so a cached snapshot never stretches a removal past it (§8).
  const isBraid = condition.type === "span";
  const until = isBraid ? Math.min(expiry, readAt + BRAID_REVOCATION_BOUND_MS) : expiry;
  return isBraid && until <= now ? "not_applicable" : { condition, isBraid, until };
}

/**
 * The ledger's ISO window as the proof's epoch milliseconds. A window with no start (the widest
 * there is), or a condition with no compiled form it needs, keeps the row out of the proof rather
 * than in it unfiltered.
 */
function proofCondition(condition: GrantCondition): AuthorizationCondition | "not_applicable" {
  const compiled = compiledFormOf(condition);
  if (compiled === "not_applicable") return "not_applicable";
  if (condition.from === undefined) return "not_applicable";
  const from = epochMillisecondsOf(condition.from);
  const until = condition.until === undefined ? null : epochMillisecondsOf(condition.until);
  if (from === "not_applicable" || until === "not_applicable") return "not_applicable";

  return { type: condition.type, ...compiled, from, until };
}

/**
 * Only a span braid carries a compiled form, and it always does (ADR-201 §3): its stored one
 * under a `where`, the explicit "every span" form under none, rows stored before that form
 * existed included. A `where` without its compiled form, or one on another type, is refused.
 */
function compiledFormOf(
  condition: GrantCondition,
): Pick<AuthorizationCondition, "where" | "compiledWhere"> | "not_applicable" {
  const where = condition.where ?? "";
  const { compiledWhere } = condition;
  if (condition.type !== "span") {
    return where === "" && compiledWhere === undefined ? {} : "not_applicable";
  }
  if (where === "") {
    return compiledWhere === undefined
      ? { compiledWhere: BRAID_CONDITION_EVERY_SPAN }
      : "not_applicable";
  }
  return compiledWhere === undefined ? "not_applicable" : { where, compiledWhere };
}

function epochMillisecondsOf(iso: string): number | "not_applicable" {
  try {
    return Temporal.Instant.from(iso).epochMilliseconds;
  } catch (error) {
    if (error instanceof RangeError) return "not_applicable";
    throw error;
  }
}

function proofPrincipal(principal: AuthzPrincipalRef): Authorization["principal"] {
  switch (principal.type) {
    case "user":
      return { type: "user", id: principal.id };
    case "apiKey":
      return { type: "apiKey", id: principal.id };
    case "anonymous":
      return { type: "anonymous" };
  }
}
