import {
  ApiKeyAlreadyRevokedError,
  ApiKeyExpiredError,
  ApiKeyNotFoundError,
  ApiKeyNotOwnedError,
  type ApiKey,
  type RotateApiKeyInput,
  API_KEY_PREFIX,
  INGEST_KEY_PREFIX,
  isSystemApiKey,
} from "@langwatch/api-key-contract";
import { PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";
import { type AuthzApi, PersonalProjectKeyOwnerOnlyError } from "@langwatch/authz-contract";
import { type OrganizationApi, TeamNotFoundError } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { nowInstant, toEpochMs } from "@langwatch/time";

import type { ApiKeyRepository } from "../repositories/api-key.repository.ts";
import { ApiKeyGrantsService } from "./api-key-grants.service.ts";
import type { ApiKeyTokenResolutionService } from "./api-key-token-resolution.service.ts";
import type { ApiKeyTokenService } from "./api-key-token.service.ts";

type RotationAuthz = Pick<
  AuthzApi,
  | "listApiKeyBindings"
  | "listScopeBindings"
  | "listUserBindings"
  | "findRolePermissions"
  | "findClosedPersonalProjects"
>;
type RotationOrganizations = Pick<OrganizationApi, "getPersonalWorkspace">;
type RotationProjects = Pick<ProjectApi, "findPersonalProjectIds">;

/**
 * A new secret for the same key: a new lookup id and hash on the same row, so its id, settings,
 * grants and usage stay. The old lookup id's shared answer becomes a refusal, as on revoke, so
 * the old secret is refused at once on every pod. Spec: specs/api-keys/api-key-rotation.feature
 */
export class ApiKeyRotationService {
  static create(options: {
    repository: ApiKeyRepository;
    authz: RotationAuthz;
    organizations: RotationOrganizations;
    projects: RotationProjects;
    tokens: ApiKeyTokenService;
    answers: Pick<ApiKeyTokenResolutionService, "forget">;
  }): ApiKeyRotationService {
    return new ApiKeyRotationService({
      ...options,
      bindings: ApiKeyGrantsService.create({ authz: options.authz }),
    });
  }

  private readonly repository: ApiKeyRepository;
  private readonly bindings: ApiKeyGrantsService;
  private readonly authz: RotationAuthz;
  private readonly organizations: RotationOrganizations;
  private readonly projects: RotationProjects;
  private readonly tokens: ApiKeyTokenService;
  private readonly answers: Pick<ApiKeyTokenResolutionService, "forget">;

  private constructor(deps: {
    repository: ApiKeyRepository;
    bindings: ApiKeyGrantsService;
    authz: RotationAuthz;
    organizations: RotationOrganizations;
    projects: RotationProjects;
    tokens: ApiKeyTokenService;
    answers: Pick<ApiKeyTokenResolutionService, "forget">;
  }) {
    this.repository = deps.repository;
    this.bindings = deps.bindings;
    this.authz = deps.authz;
    this.organizations = deps.organizations;
    this.projects = deps.projects;
    this.tokens = deps.tokens;
    this.answers = deps.answers;
  }

  /** The owner, or an organization admin where the key opens nothing closed to them (ADR-272). */
  async rotate(input: RotateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    const existing = await this.repository.findByIdInOrganization(input);
    if (!existing || isSystemApiKey(existing)) {
      throw new ApiKeyNotFoundError(input.id);
    }

    if (
      !input.callerIsAdmin &&
      (existing.userId === null || existing.userId !== input.callerUserId)
    ) {
      throw new ApiKeyNotOwnedError(input.id);
    }

    if (existing.revokedAt) {
      throw new ApiKeyAlreadyRevokedError(input.id);
    }

    if (existing.expiresAt && toEpochMs(existing.expiresAt) <= nowInstant().epochMilliseconds) {
      throw new ApiKeyExpiredError(input.id);
    }

    // Whoever else rotates a person's key is given its secret, so the key names them as its maker
    // (ADR-272). The person rotating it back never undoes that: keys made with it still work.
    const isSomebodyElses = existing.userId !== null && existing.userId !== input.callerUserId;
    if (existing.userId !== null && isSomebodyElses) {
      await this.assertOthersMayRotate({
        organizationId: input.organizationId,
        userId: existing.userId,
      });
    }

    const generated = this.tokens.generate({
      prefix: existing.ingestSourceType ? INGEST_KEY_PREFIX : API_KEY_PREFIX,
    });
    const rotated = await this.repository.rotateSecret({
      id: input.id,
      organizationId: input.organizationId,
      lookupId: generated.lookupId,
      hashedSecret: generated.hashedSecret,
      ...(isSomebodyElses ? { createdByUserId: input.callerUserId } : {}),
    });
    await this.answers.forget({ lookupId: existing.lookupId, revoked: true });

    const { hashedSecret: _hashedSecret, ...apiKey } = await this.bindings.attachOne(rotated);
    return { token: generated.token, apiKey };
  }

  /** A person's key is theirs alone to rotate where they were given the right to look, whatever the
   *  switch says, and where their own project is closed to the organization's admins. */
  private async assertOthersMayRotate(person: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    if (await this.wasGivenRight(person)) throw new PersonalProjectKeyOwnerOnlyError();

    const projectIds = await this.personalProjectIdsOf(person);
    if (projectIds.length === 0) return;
    const closed = await this.authz.findClosedPersonalProjects({
      organizationId: person.organizationId,
      projectIds,
      asker: { type: "organizationAdmins" },
    });
    if (closed.size > 0) throw new PersonalProjectKeyOwnerOnlyError();
  }

  /** Read from the grant itself, not from what the person may do today: a suspension or a smaller
   *  seat only sets the right aside, and a key regains it the day that is lifted. */
  private async wasGivenRight(person: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    const now = nowInstant().epochMilliseconds;
    const bindings = await this.authz.listUserBindings(person);
    const roleIds = bindings.flatMap(({ scopeType, customRoleId, expiresAt }) =>
      scopeType === "ORGANIZATION" && customRoleId && (!expiresAt || toEpochMs(expiresAt) > now)
        ? [customRoleId]
        : [],
    );
    if (roleIds.length === 0) return false;
    const roles = await this.authz.findRolePermissions({
      organizationId: person.organizationId,
      roleIds,
    });
    return roles.some(({ permissions }) => permissions.includes(PERSONAL_PROJECTS_VIEW_PERMISSION));
  }

  /** By the project's own record and by its team's: either may be the one that names the owner. */
  private async personalProjectIdsOf({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<string[]> {
    const [named, workspace] = await Promise.all([
      this.projects.findPersonalProjectIds({ organizationId, ownerUserIds: [userId] }),
      this.organizations
        .getPersonalWorkspace({ organizationId, userId })
        .catch((error: unknown) => {
          if (TeamNotFoundError.is(error)) return null;
          throw error;
        }),
    ]);
    return [...new Set([...named, ...(workspace ? [workspace.project.id] : [])])];
  }
}
