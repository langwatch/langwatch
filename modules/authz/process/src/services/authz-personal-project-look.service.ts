import { createHash } from "node:crypto";

import { isStaffAccessApiKey } from "@langwatch/api-key-contract";
import {
  type ApiKeyOrigin,
  type AuthzAsker,
  type AuthzDecision,
  type AuthzPrincipalRef,
  type AuthzScopeRef,
  type PersonalProject,
  type PersonalProjectLook,
  PersonalProjectLookNotRecordedError,
  scopeOrganizationId,
} from "@langwatch/authz-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";

import {
  AuthzReadAuditWindowService,
  READ_AUDIT_WINDOW_MS,
} from "../features/read-audit/services/authz-read-audit-window.service.ts";
import type { AuthzAuditRow } from "../repositories/authz-audit-trail.repository.ts";
import type { AuthzLookRecordRepository } from "../repositories/authz-look-record.repository.ts";
import type { AuthzReadRepository } from "../repositories/authz-read.repository.ts";

export const PERSONAL_PROJECT_VIEW_ACTION = "personal_project.view";

/** How a look by one of our staff's access keys is labelled: never by a person's name. */
export const STAFF_KEY_LABEL = "LangWatch staff";

/** Longer than a window, so a question a request asks last is still covered by its door's row. */
const COVERED_MS = 2 * READ_AUDIT_WINDOW_MS;

/** One personal project, or personal team, that was opened, whose it is and what opened it. */
export type OpenedPlace = Readonly<{ type: "project" | "team"; id: string }> & PersonalProjectLook;

/** An allowed look inside personal projects, and who took it. */
export type PersonalProjectLookTaken = Readonly<{
  principal: AuthzPrincipalRef;
  keyOrigin: ApiKeyOrigin | null;
  organizationId: string;
  /** The permission that was asked for; what was searched or seen is never known here. */
  permission: string;
  isOpen: boolean;
  opened: readonly OpenedPlace[];
  /** The operator acting as the principal: null when nobody is, undefined when not known. */
  impersonatorId: string | null | undefined;
}>;

type LookForOneReason = Omit<PersonalProjectLookTaken, "principal"> &
  Readonly<{
    principal: Exclude<AuthzPrincipalRef, { type: "anonymous" }>;
    because: PersonalProjectLook["because"];
  }>;

type AuthzPersonalProjectLookOptions = Readonly<{
  records: AuthzLookRecordRepository;
  reads: Pick<AuthzReadRepository, "findApiKeyName" | "findNewestAuditRowAt">;
  now?: () => number;
  logger?: Pick<Logger, "warn" | "error">;
}>;

/**
 * ADR-272, decision 7: a look in someone else's personal project writes one audit row per asker,
 * reason, staff member, project set and window, awaited before the answer. Its id carries its time
 * slot: a look finds another process's row for it a slot before or, if that clock is ahead, after.
 */
export class AuthzPersonalProjectLookService {
  static create({
    now = Date.now,
    logger = createLogger("langwatch:authz:personal-project-looks"),
    ...stores
  }: AuthzPersonalProjectLookOptions): AuthzPersonalProjectLookService {
    return new AuthzPersonalProjectLookService({ ...stores, now, logger });
  }

  private readonly window: AuthzReadAuditWindowService;
  /** Each person's opened places, whichever row named them. */
  private readonly covered: AuthzReadAuditWindowService;

  private constructor(private readonly deps: Required<AuthzPersonalProjectLookOptions>) {
    const { now } = deps;
    this.window = AuthzReadAuditWindowService.create({ now });
    this.covered = AuthzReadAuditWindowService.create({ now, windowMs: COVERED_MS });
  }

  /**
   * Refuses the look when its row cannot be written and it is by the right, or overseer access is
   * off. Any other look goes ahead with a warning in our own logs. An owner's own read is no look,
   * unless an operator is acting as them.
   */
  async record({ principal, ...look }: PersonalProjectLookTaken): Promise<void> {
    if (principal.type === "anonymous") return;
    for (const because of new Set(look.opened.map((place) => place.because))) {
      const opened = look.opened.filter((place) => place.because === because);
      await this.recordForOneReason({ ...look, principal, because, opened });
    }
  }

  /** Records the look an engine decision allowed; one that allowed no look records nothing. */
  async recordDecision({
    decision: { personalProjectLook, principal, scope, permission },
    asker,
    personalProject,
    impersonatorId,
  }: {
    decision: AuthzDecision;
    asker: AuthzAsker;
    personalProject: PersonalProject | null;
    impersonatorId?: string | null | undefined;
  }): Promise<void> {
    if (!personalProjectLook || !personalProject || scope.type === "organization") return;
    await this.record({
      principal,
      keyOrigin: asker.keyOrigin,
      organizationId: scopeOrganizationId(scope),
      permission,
      isOpen: personalProject.isOpen,
      opened: [{ ...placeOf(scope), ...personalProjectLook }],
      impersonatorId,
    });
  }

  private async recordForOneReason(look: LookForOneReason): Promise<void> {
    const { principal, because, opened, impersonatorId } = look;
    if (because === "own" && !impersonatorId) return;
    const covers = opened.map(({ type, id }) =>
      [principal.type, principal.id, because, type, id].join("\u0000"),
    );
    // Someone who only knows the user id asks behind a door that recorded who really looked.
    const isFollowUp = principal.type === "user" && impersonatorId === undefined;
    if (isFollowUp && covers.every((key) => this.covered.holds(key))) return;

    if (await this.recordOnce(look)) covers.forEach((key) => this.covered.note(key));
  }

  /** Whether the look has its row; throws where a look without one is refused. */
  private async recordOnce(look: LookForOneReason): Promise<boolean> {
    const key = windowKeyOf(look);
    try {
      let recordedAtMs: number | undefined;
      const send = async () => {
        recordedAtMs = await this.write({ look, key });
      };
      await this.window.once({ key, send });
      if (recordedAtMs !== undefined) this.window.noteSince({ key, sinceMs: recordedAtMs });
      return true;
    } catch (error) {
      const { because, organizationId, permission } = look;
      const facts = { error, because, organizationId, permission, projects: look.opened.length };
      if (because === "right" || !look.isOpen) {
        this.deps.logger.error(facts, "personal project look not recorded; it is refused");
        throw new PersonalProjectLookNotRecordedError();
      }
      this.deps.logger.warn(facts, "personal project look not recorded; it goes ahead");
      return false;
    }
  }

  /** When the look's row was written: now, or up to a window ago by another process. */
  private async write({ look, key }: { look: LookForOneReason; key: string }): Promise<number> {
    const { principal, opened, because, permission, organizationId, impersonatorId } = look;
    const now = this.deps.now();
    const slot = Math.floor(now / READ_AUDIT_WINDOW_MS);
    const idIn = (index: number) => `authz-personal-project-view-${key}-${index}`;
    const ids = [idIn(slot + 1), idIn(slot), idIn(slot - 1)];
    // Asked first without the lock: most looks find the row another process wrote.
    const written = await this.deps.reads.findNewestAuditRowAt({ organizationId, ids });
    if (written && now - written.epochMilliseconds < READ_AUDIT_WINDOW_MS) {
      return written.epochMilliseconds;
    }
    const projectIds = idsOf(opened, "project");
    const teamIds = idsOf(opened, "team");
    const ownerUserIds = [
      ...new Set(opened.flatMap(({ ownerUserId }) => (ownerUserId === null ? [] : [ownerUserId]))),
    ].toSorted();
    const row: AuthzAuditRow = {
      id: idIn(slot),
      createdAt: Temporal.Instant.fromEpochMilliseconds(now),
      userId: auditUserIdOf(look),
      organizationId,
      ...(projectIds.length === 1 && teamIds.length === 0 ? { projectId: projectIds[0] } : {}),
      action: PERSONAL_PROJECT_VIEW_ACTION,
      metadata: {
        because,
        permission,
        projectIds,
        ...(teamIds.length > 0 ? { teamIds } : {}),
        ownerUserIds,
        ...(impersonatorId ? { impersonatorId } : {}),
        ...(principal.type === "apiKey" ? await this.keyFactsOf(look) : {}),
      },
    };
    const since = Temporal.Instant.fromEpochMilliseconds(now - READ_AUDIT_WINDOW_MS);
    const standing = await this.deps.records.insertOnce({ key, row, ids, since });
    return standing.epochMilliseconds;
  }

  /** The key a row names; a staff access key goes under our one label, never its approver's. */
  private async keyFactsOf({
    principal: { id: apiKeyId },
    keyOrigin,
  }: LookForOneReason): Promise<Record<string, string>> {
    const name = await this.deps.reads.findApiKeyName(apiKeyId);
    const facts = { channel: "api", apiKeyId };
    if (name === null) return facts;
    const isStaffKey = isStaffAccessApiKey({ name, isSystemManaged: keyOrigin?.isSystemManaged });

    return isStaffKey
      ? { ...facts, staffPrincipal: STAFF_KEY_LABEL }
      : { ...facts, apiKeyName: name };
  }
}

function placeOf(
  scope: Exclude<AuthzScopeRef, { type: "organization" }>,
): Pick<OpenedPlace, "type" | "id"> {
  if (scope.type === "resource") return { type: "project", id: scope.projectId };
  return { type: scope.type, id: scope.id };
}

/** Who, why, which staff member and which set of places, as one short key. */
function windowKeyOf({ principal, because, impersonatorId, opened }: LookForOneReason): string {
  const places = opened.map(({ type, id }) => `${type}:${id}`).toSorted();
  const parts = [principal.type, principal.id, because, impersonatorId ?? null, places];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function idsOf(opened: readonly OpenedPlace[], type: OpenedPlace["type"]): string[] {
  return opened.flatMap((place) => (place.type === type ? [place.id] : [])).toSorted();
}

/** A person, a key's user, or for a key with no user the key, as the REST door files its rows. */
function auditUserIdOf({ principal, keyOrigin }: LookForOneReason): string {
  if (principal.type === "user") return principal.id;
  return keyOrigin?.userId ?? `apikey:${principal.id}`;
}
