/**
 * One CLI login across organizations (ADR-212): the approval plans one part per organization,
 * the exchange mints one key per part, each refresh re-proves every part and, for a login that
 * reaches all organizations, mints a key for one joined since.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import { ApiKeyScopeViolationError, type CliKeyScopeSummary } from "@langwatch/api-key-contract";
import type { CliLoginReach } from "@langwatch/auth-contract";
import { OrganizationSuspendedError } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import {
  cliLoginSelection,
  hasLoginKeyRunOut,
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
import { CliDeviceLoginAuditService } from "./cli-device-login-audit.service.ts";
import { CliDeviceLoginPlanService } from "./cli-device-login-plan.service.ts";
import type { CliRefreshTokenRecord } from "./cli-device-session.service.ts";

const logger = createLogger("langwatch:auth-cli");

const DAY_MS = 24 * 60 * 60 * 1000;

/** A key one exchange or refresh minted, as the CLI receives it. */
export type CliLoginMintedKey = Readonly<{
  organizationId: string;
  token: string;
  scope: CliKeyScopeSummary;
}>;

/** The `login` field of an exchange or refresh answer (wire contract, ADR-212). */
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
  removed: readonly Readonly<{
    id: string;
    name: string;
    slug: string;
    reason: string;
    session_limit_days?: number;
  }>[];
}>;

/** A login a refresh re-proved: its parts now, the home organization and what it minted. */
export type CliAdmittedLogin = Readonly<{
  login: CliLogin;
  homeOrganizationId: string;
  homeApiKeyId: string;
  minted: readonly CliLoginMintedKey[];
}>;

/** Why a refresh dropped one part, and for an expiry the limit in days that ended it. */
type CliLoginLoss = Readonly<{ reason: CliLoginRemovalReason; session_limit_days?: number }>;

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
    return new CliDeviceLoginService(
      flow,
      CliDeviceLoginPlanService.create({ flow, keys }),
      CliDeviceLoginAuditService.create({ flow }),
    );
  }

  private constructor(
    private readonly flow: CliDeviceFlowCollaborators,
    private readonly plans: CliDeviceLoginPlanService,
    private readonly audits: CliDeviceLoginAuditService,
  ) {}

  /** The parts an approval stamps; any refusal stamps nothing. */
  planLogin(input: {
    person: CliBrowserSession;
    reach: CliLoginReach;
    managementRequested: boolean;
  }): Promise<CliLoginPlannedPart[]> {
    return this.plans.planLogin(input);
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

    // A login that reaches nothing replaces nothing.
    if (parts.length > 0) await this.retireDeviceKeysOutside({ userId, deviceLabel, keep: parts });
    const login: CliLogin = { reach, management, device_label: deviceLabel, parts, removed: [] };
    for (const part of parts) {
      await this.audits.keyRow({ userId, part, action: "auth.cli_login.started", deviceLabel });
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
      const lost = await this.lostReason({ userId: record.user_id, part, sessionAnchorMs });
      if (lost === null) {
        parts.push(part);
        continue;
      }
      removed.push({ ...organizationFields(part), ...lost });
      if (lost.reason !== "revoked") {
        await this.retirePart({ userId: record.user_id, part, cause: lost.reason });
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

  /** Revokes every key of a login, each end in its audit log; returns organizations left live. */
  async endLogin({ userId, login }: { userId: string; login: CliLogin }): Promise<string[]> {
    const failed: string[] = [];
    for (const part of await this.audits.findUnendedParts(login.parts)) {
      if (!(await this.revokePartKey({ userId, part }))) {
        failed.push(part.organization_id);
        continue;
      }
      const deviceLabel = login.device_label;
      await this.audits.keyRow({ userId, part, action: "auth.cli_login.ended", deviceLabel });
    }
    return failed;
  }

  /** Retires one part's key, trying twice; false when it is still live. */
  private async revokePartKey({ userId, part }: { userId: string; part: CliLoginPart }) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.flow.apiKeys().revokeCliLoginKeyForLogout({
          apiKeyId: part.api_key_id,
          userId,
          organizationId: part.organization_id,
        });
        return true;
      } catch (error) {
        logger.warn(
          { error, apiKeyId: part.api_key_id, userId, attempt },
          "[auth-cli] failed to revoke a login's key on logout",
        );
      }
    }
    return false;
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
        ...(entry.session_limit_days ? { session_limit_days: entry.session_limit_days } : {}),
      })),
    };
  }

  /** One part's key; a ceiling refusal or a suspended organization skips only that part. */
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
      if (!ApiKeyScopeViolationError.is(error) && !OrganizationSuspendedError.is(error))
        throw error;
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

  /** Whether a part's membership, session limit and key all still stand. */
  async holdsPart(input: Parameters<CliDeviceLoginService["lostReason"]>[0]): Promise<boolean> {
    return (await this.lostReason(input)) === null;
  }

  /** Why a part is lost now, with the session limit that ended it, or null while it holds. */
  private async lostReason({
    userId,
    part,
    sessionAnchorMs,
  }: {
    userId: string;
    part: CliLoginPart;
    sessionAnchorMs: number;
  }): Promise<CliLoginLoss | null> {
    const maxDays = await this.flow.directory().maxSessionDurationDays(part.organization_id);
    const expired: CliLoginLoss =
      maxDays > 0 ? { reason: "expired", session_limit_days: maxDays } : { reason: "expired" };
    const nowMs = nowInstant().epochMilliseconds;
    if (maxDays > 0 && nowMs - sessionAnchorMs > maxDays * DAY_MS) return expired;
    const isMember = await this.flow
      .directory()
      .hasActiveMembership({ userId, organizationId: part.organization_id });
    if (!isMember) return { reason: "offboarded" };

    const key = await this.flow.apiKeys().findById({ id: part.api_key_id });
    if (key === null || key.revokedAt !== null) {
      if (key?.revocationCause === "expired") return expired;
      if (key?.revocationCause === "offboarded") return { reason: "offboarded" };
      return { reason: "revoked" };
    }
    return hasLoginKeyRunOut({ key, nowMs }) ? expired : null;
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
    const userId = record.user_id;
    if (!(await this.plans.canGrowInto({ userId, organizationId, sessionAnchorMs }))) return null;
    // A held account mints no key (ADR-223 decision 3). A login with a surviving part grows it on a
    // refresh once accepted; one with none ends, and the person signs in again after the Accept.
    if (await this.flow.directory().isHeldForReview({ userId })) return null;
    const management = login.management
      ? await this.plans.managementHeld({ userId: record.user_id, organizationId })
      : [];
    const planned: CliLoginPlannedPart = {
      ...(await this.plans.organizationOf(organizationId)),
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
    await this.audits.keyRow({
      userId: record.user_id,
      part,
      action: "auth.cli_login.started",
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

  /** The approval, in each organization it reaches, the moment the person approves it. */
  auditApproval(input: Parameters<CliDeviceLoginAuditService["approval"]>[0]): Promise<void> {
    return this.audits.approval(input);
  }
}

function organizationFields(entry: CliLoginOrganization): CliLoginOrganization {
  return {
    organization_id: entry.organization_id,
    organization_name: entry.organization_name,
    organization_slug: entry.organization_slug,
  };
}
