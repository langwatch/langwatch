/**
 * One CLI login across organizations (ADR-210): the approval plans one part per organization,
 * the exchange mints one key per part, each refresh re-proves every part and, for a login that
 * reaches all organizations, mints a key for one joined since.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import {
  AggregateProjectHasNoCredentialError,
  ApiKeyScopeViolationError,
  type CliKeyScopeSummary,
} from "@langwatch/api-key-contract";
import { CliDeviceFlowRefusedError, type CliLoginReach } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";

import {
  cliLoginSelection,
  loginOrganizationOf,
  reachGrowsWithMemberships,
  type CliLogin,
  type CliLoginOrganization,
  type CliLoginPart,
  type CliLoginPlannedPart,
  type CliLoginRemovalReason,
  type CliLoginRemoved,
} from "../rules/cli-login.rules.ts";
import type { CliBrowserSession, CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceKeysService } from "./cli-device-keys.service.ts";
import type { CliRefreshTokenRecord } from "./cli-device-session.service.ts";

const logger = createLogger("langwatch:auth-cli");

const DAY_MS = 24 * 60 * 60 * 1000;

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/** A key one exchange or refresh minted, as the CLI receives it. */
export type CliLoginMintedKey = Readonly<{
  organizationId: string;
  token: string;
  scope: CliKeyScopeSummary;
}>;

/** The `login` field of an exchange or refresh answer (wire contract, ADR-210). */
export type CliLoginAnswer = Readonly<{
  reach: CliLoginReach;
  default_organization_id: string;
  organizations: readonly Readonly<{
    id: string;
    name: string;
    slug: string;
    role: string | null;
    cli_api_key?: string;
    cli_api_key_scope?: Readonly<{
      kind: "organization" | "projects";
      project_ids: string[];
      permissions: string[];
    }>;
    personal_project?: Readonly<{ id: string; slug: string; name: string }>;
  }>[];
  removed: readonly Readonly<{ id: string; name: string; slug: string; reason: string }>[];
}>;

/** A login a refresh re-proved: its parts now, the home organization and what it minted. */
export type CliAdmittedLogin = Readonly<{
  login: CliLogin;
  homeOrganizationId: string;
  homeApiKeyId: string;
  minted: readonly CliLoginMintedKey[];
}>;

/** A refresh's verdict on a login: what still holds, or that no organization is left. */
export type CliLoginAdmission =
  | ({ kind: "admitted" } & CliAdmittedLogin)
  | Readonly<{ kind: "lost_everywhere" }>;

/** Multi-organization logins: planned at approval, minted at exchange, re-proved per refresh. */
export class CliDeviceLoginService {
  static create({
    flow,
    keys,
  }: {
    flow: CliDeviceFlowCollaborators;
    keys: CliDeviceKeysService;
  }): CliDeviceLoginService {
    return new CliDeviceLoginService(flow, keys);
  }

  private constructor(
    private readonly flow: CliDeviceFlowCollaborators,
    private readonly keys: CliDeviceKeysService,
  ) {}

  /**
   * The parts an approval stamps: every organization the reach names that the person is an
   * active member of, each with the selection its key gets. Any refusal stamps nothing.
   */
  async planLogin({
    person,
    reach,
    managementRequested,
  }: {
    person: CliBrowserSession;
    reach: CliLoginReach;
    managementRequested: boolean;
  }): Promise<CliLoginPlannedPart[]> {
    if (reach.kind === "projects") {
      if (managementRequested) throw managementNeedsOrganization();
      return this.planProjects({ person, projectIds: reach.project_ids });
    }

    const organizationIds =
      reach.kind === "all"
        ? await this.flow.directory().listActiveOrganizationIds(person.id)
        : [...new Set(reach.organization_ids)];
    if (organizationIds.length === 0) {
      throw refused("forbidden", "You are not an active member of any organization", 403);
    }
    for (const organizationId of organizationIds) {
      const isMember = await this.flow
        .directory()
        .hasActiveMembership({ userId: person.id, organizationId });
      if (!isMember) {
        throw refused("forbidden", `Not a member of organization ${organizationId}`, 403);
      }
    }

    const management = managementRequested
      ? await this.managementByOrganization({ person, organizationIds })
      : new Map<string, string[]>();
    if (managementRequested && [...management.values()].every((held) => held.length === 0)) {
      throw refused(
        "management_not_permitted",
        "You hold no management permission in any of these organizations, so the CLI login " +
          "cannot include management access. Run `langwatch login` without --management.",
        403,
      );
    }

    const plan: CliLoginPlannedPart[] = [];
    for (const organizationId of organizationIds) {
      plan.push({
        ...(await this.organizationOf(organizationId)),
        selection: cliLoginSelection({
          organizationId,
          management: management.get(organizationId) ?? [],
        }),
      });
    }
    return plan;
  }

  /**
   * Mints one key per planned part the person still belongs to, after revoking this device's
   * login keys in every other organization: a new login replaces the one on that machine.
   */
  async mintLogin({
    userId,
    reach,
    management,
    plan,
    deviceLabel,
    sessionStartedAtMs,
  }: {
    userId: string;
    reach: CliLoginReach;
    management: boolean;
    plan: readonly CliLoginPlannedPart[];
    deviceLabel: string;
    sessionStartedAtMs: number;
  }): Promise<{ login: CliLogin; minted: CliLoginMintedKey[] }> {
    const parts: CliLoginPart[] = [];
    const minted: CliLoginMintedKey[] = [];
    for (const planned of plan) {
      const isMember = await this.flow
        .directory()
        .hasActiveMembership({ userId, organizationId: planned.organization_id });
      if (!isMember) continue;
      const key = await this.mintPart({ userId, planned, deviceLabel, sessionStartedAtMs });
      if (!key) continue;
      parts.push({ ...organizationFields(planned), api_key_id: key.apiKeyId });
      minted.push({ organizationId: planned.organization_id, token: key.token, scope: key.scope });
    }

    await this.retireDeviceKeysOutside({ userId, deviceLabel, keep: parts });
    const login: CliLogin = { reach, management, device_label: deviceLabel, parts, removed: [] };
    for (const part of parts) {
      await this.audit({ userId, part, action: "auth.cli_login.approved", deviceLabel });
    }
    return { login, minted };
  }

  /**
   * Re-proves every part of a login at a refresh. A part whose organization's session limit
   * ran out, whose member left, or whose key an admin revoked is dropped with its reason and
   * never minted again; a login reaching all organizations gains one joined since.
   */
  async admitLogin({
    record,
    login,
  }: {
    record: CliRefreshTokenRecord;
    login: CliLogin;
  }): Promise<CliLoginAdmission> {
    const sessionAnchorMs = record.client_info?.session_started_at ?? record.issued_at;
    const parts: CliLoginPart[] = [];
    const removed: CliLoginRemoved[] = [...login.removed];
    for (const part of login.parts) {
      const reason = await this.lostReason({ userId: record.user_id, part, sessionAnchorMs });
      if (reason === null) {
        parts.push(part);
        continue;
      }
      removed.push({ ...organizationFields(part), reason });
      if (reason !== "revoked") {
        await this.retirePart({ userId: record.user_id, part, cause: reason });
      }
    }

    const minted: CliLoginMintedKey[] = [];
    if (reachGrowsWithMemberships(login.reach)) {
      const known = new Set([...parts, ...removed].map((entry) => entry.organization_id));
      const joined = (await this.flow.directory().listActiveOrganizationIds(record.user_id)).filter(
        (organizationId) => !known.has(organizationId),
      );
      for (const organizationId of joined) {
        const grown = await this.growInto({ record, login, organizationId, sessionAnchorMs });
        if (!grown) continue;
        parts.push(grown.part);
        minted.push(grown.minted);
      }
    }

    const home = parts.find((part) => part.organization_id === record.organization_id) ?? parts[0];
    if (!home) return { kind: "lost_everywhere" };

    await this.extendParts({ userId: record.user_id, parts, sessionAnchorMs });
    return {
      kind: "admitted",
      login: { ...login, parts, removed },
      homeOrganizationId: home.organization_id,
      homeApiKeyId: home.api_key_id,
      minted,
    };
  }

  /** Revokes every key of a login at logout, best effort, and notes the end in each audit log. */
  async endLogin({ userId, login }: { userId: string; login: CliLogin }): Promise<void> {
    for (const part of login.parts) {
      try {
        await this.flow.apiKeys().revokeCliLoginKeyForLogout({
          apiKeyId: part.api_key_id,
          userId,
          organizationId: part.organization_id,
        });
        await this.audit({
          userId,
          part,
          action: "auth.cli_login.ended",
          deviceLabel: login.device_label,
        });
      } catch (error) {
        logger.warn(
          { error, apiKeyId: part.api_key_id, userId },
          "[auth-cli] failed to revoke a login's key on logout",
        );
      }
    }
  }

  /** The `login` field of an answer: live parts with their roles, and what was lost. */
  async answerFor({
    userId,
    login,
    homeOrganizationId,
    minted,
    personalProject,
  }: {
    userId: string;
    login: CliLogin;
    homeOrganizationId: string;
    minted: readonly CliLoginMintedKey[];
    personalProject?: Readonly<{ id: string; slug: string; name: string }> | undefined;
  }): Promise<CliLoginAnswer> {
    const organizations = [];
    for (const part of login.parts) {
      const key = minted.find((entry) => entry.organizationId === part.organization_id);
      const role = await this.flow
        .directory()
        .findActiveMemberRole({ userId, organizationId: part.organization_id });
      organizations.push({
        ...loginOrganizationOf(part),
        role,
        ...(key
          ? {
              cli_api_key: key.token,
              cli_api_key_scope: {
                kind: key.scope.kind,
                project_ids: key.scope.projectIds,
                permissions: key.scope.permissions,
              },
            }
          : {}),
        ...(personalProject && part.organization_id === homeOrganizationId
          ? { personal_project: personalProject }
          : {}),
      });
    }
    return {
      reach: login.reach,
      default_organization_id: homeOrganizationId,
      organizations,
      removed: login.removed.map((entry) => ({
        ...loginOrganizationOf(entry),
        reason: entry.reason,
      })),
    };
  }

  private async planProjects({
    person,
    projectIds,
  }: {
    person: CliBrowserSession;
    projectIds: readonly string[];
  }): Promise<CliLoginPlannedPart[]> {
    const byOrganization = new Map<string, string[]>();
    for (const projectId of new Set(projectIds)) {
      const project = await this.flow.directory().findLiveProjectAnywhere(projectId);
      if (project === null) {
        throw refused("forbidden", "Project not found or unavailable", 403);
      }
      if (isAggregateProjectKind(project.kind)) {
        const refusal = new AggregateProjectHasNoCredentialError();
        throw refused(refusal.code, refusal.message, 403);
      }
      if (project.isPersonal && project.ownerUserId !== person.id) {
        throw refused(
          "personal_project_not_allowed",
          "Another user's personal project can't be part of your login.",
          400,
        );
      }
      const reaches =
        (await this.flow
          .directory()
          .hasActiveMembership({ userId: person.id, organizationId: project.organizationId })) &&
        (await this.flow.canViewProject({ userId: person.id, projectId: project.id }));
      if (!reaches) {
        throw refused("forbidden", `You do not have access to project ${project.slug}.`, 403);
      }
      byOrganization.set(project.organizationId, [
        ...(byOrganization.get(project.organizationId) ?? []),
        project.id,
      ]);
    }

    const plan: CliLoginPlannedPart[] = [];
    for (const [organizationId, ids] of byOrganization) {
      plan.push({
        ...(await this.organizationOf(organizationId)),
        selection: cliLoginSelection({ organizationId, projectIds: ids, management: [] }),
      });
    }
    return plan;
  }

  /** The management permissions held in each organization; none held is an empty list. */
  private async managementByOrganization({
    person,
    organizationIds,
  }: {
    person: CliBrowserSession;
    organizationIds: readonly string[];
  }): Promise<Map<string, string[]>> {
    const held = new Map<string, string[]>();
    for (const organizationId of organizationIds) {
      held.set(organizationId, await this.managementHeld({ userId: person.id, organizationId }));
    }
    return held;
  }

  private async managementHeld({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<string[]> {
    try {
      return await this.keys.managementPermissionsHeld({ person: { id: userId }, organizationId });
    } catch (error) {
      if (error instanceof CliDeviceFlowRefusedError) return [];
      throw error;
    }
  }

  private async organizationOf(organizationId: string): Promise<CliLoginOrganization> {
    const organization = await this.flow.directory().getOrganization(organizationId);
    return {
      organization_id: organization.id,
      organization_name: organization.name,
      organization_slug: organization.slug,
    };
  }

  /** One part's key; a ceiling refusal skips the part rather than failing the whole login. */
  private async mintPart({
    userId,
    planned,
    deviceLabel,
    sessionStartedAtMs,
  }: {
    userId: string;
    planned: CliLoginPlannedPart;
    deviceLabel: string;
    sessionStartedAtMs: number;
  }): Promise<{ token: string; apiKeyId: string; scope: CliKeyScopeSummary } | null> {
    try {
      return await this.flow.apiKeys().mintCliLoginKey({
        userId,
        organizationId: planned.organization_id,
        deviceLabel,
        selection: planned.selection,
        sessionStartedAtMs,
        maxSessionDurationDays: await this.flow
          .directory()
          .maxSessionDurationDays(planned.organization_id),
        refreshWindowMs: this.flow.sessions().refreshTokenTtlSeconds * 1000,
        followsOwner: true,
      });
    } catch (error) {
      if (!ApiKeyScopeViolationError.is(error)) throw error;
      logger.warn(
        { error, userId, organizationId: planned.organization_id },
        "[auth-cli] a login's key was refused in one organization; the login goes on without it",
      );
      return null;
    }
  }

  /** A new login on a machine replaces the old one there, also where it no longer reaches. */
  private async retireDeviceKeysOutside({
    userId,
    deviceLabel,
    keep,
  }: {
    userId: string;
    deviceLabel: string;
    keep: readonly CliLoginPart[];
  }): Promise<void> {
    const kept = new Set(keep.map((part) => part.organization_id));
    const memberOf = await this.flow.directory().listActiveOrganizationIds(userId);
    for (const organizationId of memberOf.filter((id) => !kept.has(id))) {
      try {
        await this.flow
          .apiKeys()
          .revokeCliLoginKeysForDevice({ userId, organizationId, deviceLabel });
      } catch (error) {
        logger.warn(
          { error, userId, organizationId },
          "[auth-cli] could not retire this device's previous login key in an organization",
        );
      }
    }
  }

  /** Why a part is lost now, or null while it still holds. */
  private async lostReason({
    userId,
    part,
    sessionAnchorMs,
  }: {
    userId: string;
    part: CliLoginPart;
    sessionAnchorMs: number;
  }): Promise<CliLoginRemovalReason | null> {
    const maxDays = await this.flow.directory().maxSessionDurationDays(part.organization_id);
    if (maxDays > 0 && nowInstant().epochMilliseconds - sessionAnchorMs > maxDays * DAY_MS) {
      return "expired";
    }
    const isMember = await this.flow
      .directory()
      .hasActiveMembership({ userId, organizationId: part.organization_id });
    if (!isMember) return "offboarded";

    const key = await this.flow.apiKeys().findById({ id: part.api_key_id });
    if (key === null || key.revokedAt !== null) {
      if (key?.revocationCause === "expired") return "expired";
      if (key?.revocationCause === "offboarded") return "offboarded";
      return "revoked";
    }
    return null;
  }

  private async retirePart({
    userId,
    part,
    cause,
  }: {
    userId: string;
    part: CliLoginPart;
    cause: "expired" | "offboarded";
  }): Promise<void> {
    try {
      await this.flow.apiKeys().revokeCliSessionKey({
        apiKeyId: part.api_key_id,
        userId,
        organizationId: part.organization_id,
        cause,
      });
    } catch (error) {
      logger.warn(
        { error, apiKeyId: part.api_key_id, userId },
        "[auth-cli] could not retire a lost part of a login",
      );
    }
  }

  /** A part for an organization joined since the approval, minted under the same login. */
  private async growInto({
    record,
    login,
    organizationId,
    sessionAnchorMs,
  }: {
    record: CliRefreshTokenRecord;
    login: CliLogin;
    organizationId: string;
    sessionAnchorMs: number;
  }): Promise<{ part: CliLoginPart; minted: CliLoginMintedKey } | null> {
    const management = login.management
      ? await this.managementHeld({ userId: record.user_id, organizationId })
      : [];
    const planned: CliLoginPlannedPart = {
      ...(await this.organizationOf(organizationId)),
      selection: cliLoginSelection({ organizationId, management }),
    };
    const key = await this.mintPart({
      userId: record.user_id,
      planned,
      deviceLabel: login.device_label,
      sessionStartedAtMs: sessionAnchorMs,
    });
    if (!key) return null;
    const part = { ...organizationFields(planned), api_key_id: key.apiKeyId };
    await this.audit({
      userId: record.user_id,
      part,
      action: "auth.cli_login.approved",
      deviceLabel: login.device_label,
    });
    return { part, minted: { organizationId, token: key.token, scope: key.scope } };
  }

  /** Each part's key slides with the refresh window, capped by its own organization's limit. */
  private async extendParts({
    userId,
    parts,
    sessionAnchorMs,
  }: {
    userId: string;
    parts: readonly CliLoginPart[];
    sessionAnchorMs: number;
  }): Promise<void> {
    for (const part of parts) {
      try {
        await this.flow.apiKeys().extendCliLoginKeyExpiry({
          apiKeyId: part.api_key_id,
          userId,
          organizationId: part.organization_id,
          sessionStartedAtMs: sessionAnchorMs,
          maxSessionDurationDays: await this.flow
            .directory()
            .maxSessionDurationDays(part.organization_id),
          refreshWindowMs: this.flow.sessions().refreshTokenTtlSeconds * 1000,
        });
      } catch (error) {
        logger.warn(
          { error, apiKeyId: part.api_key_id, userId },
          "[auth-cli] could not extend a login key's expiry on refresh",
        );
      }
    }
  }

  private async audit({
    userId,
    part,
    action,
    deviceLabel,
  }: {
    userId: string;
    part: CliLoginPart;
    action: "auth.cli_login.approved" | "auth.cli_login.ended";
    deviceLabel: string;
  }): Promise<void> {
    try {
      await this.flow.audit({
        organizationId: part.organization_id,
        userId,
        action,
        deviceLabel,
        apiKeyId: part.api_key_id,
      });
    } catch (error) {
      logger.warn(
        { error, organizationId: part.organization_id, userId, action },
        "[auth-cli] could not write a login's audit row",
      );
    }
  }
}

function organizationFields(entry: CliLoginOrganization): CliLoginOrganization {
  return {
    organization_id: entry.organization_id,
    organization_name: entry.organization_name,
    organization_slug: entry.organization_slug,
  };
}

function managementNeedsOrganization(): CliDeviceFlowRefusedError {
  return refused(
    "management_needs_organization",
    "Management access applies to whole organizations. Pick all or some organizations, or run `langwatch login` without --management.",
    400,
  );
}
