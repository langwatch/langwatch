import {
  ApiKeyAlreadyRevokedError,
  ApiKeyNotFoundError,
  ApiKeyNotOwnedError,
  ApiKeyReservedNameError,
  ApiKeyScopeViolationError,
  createApiKeyInputSchema,
  type ApiKey,
  type ApiKeyRevocationCause,
  type ApiKeyScope,
  type CreateApiKeyInput,
  type RevokeApiKeyInput,
  type UpdateApiKeyInput,
  API_KEY_PREFIX,
  INGEST_KEY_PREFIX,
  RESERVED_SYSTEM_KEY_NAMES,
  isStaffAccessApiKey,
  isSystemApiKey,
} from "@langwatch/api-key-contract";
import type { AuthzGrantCaller } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import { fromDate, nowInstant, type Instant } from "@langwatch/time";
import type { z } from "zod";

import type { ApiKeyRepository, StoredApiKey } from "../repositories/api-key.repository.ts";
import { createRecord, type KeyLineage } from "../rules/api-key-record.rules.ts";
import { ApiKeyBindingValidationService } from "./api-key-binding-validation.service.ts";
import type { ApiKeyGrantPolicyService } from "./api-key-grant-policy.service.ts";
import { ApiKeyGrantReleaseService } from "./api-key-grant-release.service.ts";
import { ApiKeyGrantsService } from "./api-key-grants.service.ts";
import { ApiKeyLineageService } from "./api-key-lineage.service.ts";
import type { ApiKeyTokenResolutionService } from "./api-key-token-resolution.service.ts";
import type { ApiKeyDependencies } from "./api-key.service.ts";

const logger = createLogger("langwatch:api-key:lifecycle");

const RESERVED_NAMES = new Set(RESERVED_SYSTEM_KEY_NAMES);

function publicApiKey(row: StoredApiKey): ApiKey {
  const { hashedSecret: _hashedSecret, ...key } = row;

  return key;
}

type Requester = { userId?: string | null | undefined; apiKeyId?: string | null | undefined };

/** Who answers for a key's grants: the requesting key, else the person, else the system act. */
function grantCaller({ userId, apiKeyId }: Requester): AuthzGrantCaller {
  if (apiKeyId) return { type: "apiKey", id: apiKeyId };

  return userId ? { type: "user", id: userId } : { type: "system" };
}

function actor(userId: string | null | undefined): {
  type: "user" | "system";
  id: string | null;
} {
  return userId ? { type: "user", id: userId } : { type: "system", id: null };
}

/** A key written revoked and not yet granted and activated: its token lives only here. */
export type DisabledApiKey = Readonly<{
  id: string;
  token: string;
  /** When the row was written: dates the key's own grant id, the same on every try. */
  createdAt: Instant;
  organizationId: string;
  bindings: ApiKeyScope[];
  permissions: string[] | undefined;
  actor: ReturnType<typeof actor>;
  caller: AuthzGrantCaller;
}>;

type PreparedKey = {
  parsed: z.infer<typeof createApiKeyInputSchema>;
  bindings: ApiKeyScope[];
  permissions: string[] | undefined;
  lineage: KeyLineage;
};

function disabledKey({
  id,
  token,
  createdAt,
  prepared,
}: {
  id: string;
  token: string;
  createdAt: Instant;
  prepared: PreparedKey;
}): DisabledApiKey {
  const { parsed } = prepared;

  return {
    id,
    token,
    createdAt,
    organizationId: parsed.organizationId,
    bindings: prepared.bindings,
    permissions: prepared.permissions,
    actor: actor(parsed.createdByUserId ?? parsed.userId),
    caller: grantCaller({
      userId: parsed.createdByUserId ?? parsed.userId,
      apiKeyId: parsed.callerApiKeyId,
    }),
  };
}

export class ApiKeyLifecycleService {
  static create(
    options: ApiKeyDependencies & { repository: ApiKeyRepository },
    grants: ApiKeyGrantPolicyService,
    answers: Pick<ApiKeyTokenResolutionService, "forget">,
  ): ApiKeyLifecycleService {
    return new ApiKeyLifecycleService({
      repository: options.repository,
      options,
      grants,
      answers,
    });
  }

  private readonly bindings: ApiKeyGrantsService;
  private readonly validation: ApiKeyBindingValidationService;
  private readonly repository: ApiKeyRepository;
  private readonly options: ApiKeyDependencies;
  private readonly grants: ApiKeyGrantPolicyService;
  private readonly answers: Pick<ApiKeyTokenResolutionService, "forget">;
  private readonly released: ApiKeyGrantReleaseService;
  private readonly lineages: ApiKeyLineageService;

  private constructor({
    repository,
    options,
    grants,
    answers,
  }: {
    repository: ApiKeyRepository;
    options: ApiKeyDependencies;
    grants: ApiKeyGrantPolicyService;
    answers: Pick<ApiKeyTokenResolutionService, "forget">;
  }) {
    this.repository = repository;
    this.options = options;
    this.grants = grants;
    this.answers = answers;
    this.bindings = ApiKeyGrantsService.create({ authz: options.authz });
    this.released = ApiKeyGrantReleaseService.create({ grants: options.grants });
    this.validation = ApiKeyBindingValidationService.create({ grants });
    this.lineages = ApiKeyLineageService.create({
      repository,
      authz: options.authz,
      now: nowInstant,
    });
  }

  async create(input: CreateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    return this.grantAndActivate(await this.writeDisabled(input));
  }

  /** A personal key its owner's live grants cap on every request, never at mint (ADR-212). */
  async createFollowingOwner(input: CreateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    if (!input.userId) {
      throw new ApiKeyScopeViolationError("A key that follows its owner needs an owner");
    }
    const prepared = await this.prepare(input, { ownerCeilingAtCheck: true });
    return this.grantAndActivate(await this.writeRow(prepared));
  }

  /** Validates and writes the key's row revoked; nothing is granted and no token is live yet. */
  async writeDisabled(input: CreateApiKeyInput): Promise<DisabledApiKey> {
    return this.writeRow(await this.prepare(input));
  }

  /**
   * The key an earlier attempt wrote from this same `input`, as `writeDisabled` answered it, so a
   * grant that has not landed can be retried on any server without writing another key.
   */
  async reopenDisabled({
    id,
    token,
    input,
  }: {
    id: string;
    token: string;
    input: CreateApiKeyInput;
  }): Promise<DisabledApiKey> {
    const row = await this.repository.findById({ id });
    if (!row) throw new ApiKeyNotFoundError(id);
    const createdAt = fromDate(row.createdAt);
    return disabledKey({ id, token, createdAt, prepared: await this.prepare(input) });
  }

  /**
   * Grants a written key and activates it. A grant that has not landed leaves the row revoked and
   * throws, so the same key may be granted again: its role id and binding identities are its own.
   */
  async grantAndActivate(key: DisabledApiKey): Promise<{ token: string; apiKey: ApiKey }> {
    await this.grants.writeBindings({
      apiKeyId: key.id,
      organizationId: key.organizationId,
      bindings: key.bindings,
      permissions: key.permissions,
      actor: key.actor,
      caller: key.caller,
      roleId: `apikey:${key.id}`,
      createdAt: key.createdAt,
    });

    return {
      token: key.token,
      apiKey: publicApiKey(
        await this.bindings.attachOne(
          await this.repository.activate({ id: key.id, organizationId: key.organizationId }),
        ),
      ),
    };
  }

  /** Parses and validates a create; the bindings and permissions it would grant. */
  private async prepare(
    input: CreateApiKeyInput,
    { ownerCeilingAtCheck = false }: { ownerCeilingAtCheck?: boolean } = {},
  ): Promise<PreparedKey> {
    const parsed = createApiKeyInputSchema.parse(input);
    if (!parsed.isSystemManaged && RESERVED_NAMES.has(parsed.name)) {
      throw new ApiKeyReservedNameError(parsed.name);
    }
    if (!isStaffAccessApiKey(parsed)) await this.lineages.refuseInSuspendedOrganization(parsed);

    const bindings = parsed.bindings;
    const permissions = this.grants.findValidatedPermissions({
      bindings,
      permissionMode: parsed.permissionMode ?? "all",
      permissions: parsed.permissions,
    });
    await this.validation.validateCreate({
      isSystemManaged: parsed.isSystemManaged ?? false,
      userId: parsed.userId ?? null,
      createdByUserId: parsed.createdByUserId ?? null,
      callerApiKeyId: parsed.callerApiKeyId ?? null,
      organizationId: parsed.organizationId,
      bindings,
      permissions,
      ownerCeilingAtCheck,
    });
    const effectiveBindings =
      parsed.userId || bindings.length
        ? bindings
        : [
            {
              scopeType: "ORGANIZATION" as const,
              scopeId: parsed.organizationId,
              role: "ADMIN" as const,
            },
          ];
    if (parsed.userId && effectiveBindings.length === 0) {
      throw new ApiKeyScopeViolationError("A personal API key needs at least one role binding");
    }

    const lineage = await this.lineages.lineageFor(parsed);
    return { parsed, bindings: effectiveBindings, permissions, lineage };
  }

  private async writeRow(prepared: PreparedKey): Promise<DisabledApiKey> {
    const { parsed } = prepared;
    const generated = this.options.tokens.generate({
      prefix: parsed.ingestSourceType ? INGEST_KEY_PREFIX : API_KEY_PREFIX,
    });
    const row = await this.repository.create(
      createRecord({
        parsed,
        lookupId: generated.lookupId,
        hashedSecret: generated.hashedSecret,
        grants: prepared.bindings,
        lineage: prepared.lineage,
      }),
    );

    const createdAt = fromDate(row.createdAt);
    return disabledKey({ id: row.id, token: generated.token, createdAt, prepared });
  }

  /** Every pod reads the changed key afresh: its shared answer is deleted right after the write. */
  async update(input: UpdateApiKeyInput): Promise<ApiKey> {
    const existing = await this.getInOrganization(input.id, input.organizationId);
    // A customer key already under a reserved name keeps it; no key may move into one.
    const movesIntoReservedName =
      input.name !== void 0 && input.name !== existing.name && RESERVED_NAMES.has(input.name);
    if (isSystemApiKey(existing) || movesIntoReservedName) {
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

    const hasPermissionUpdate =
      input.bindings !== void 0 || input.permissionMode !== void 0 || input.permissions !== void 0;
    const permissions = hasPermissionUpdate
      ? this.grants.findValidatedPermissions({
          bindings: input.bindings ?? [],
          permissionMode: input.permissionMode ?? existing.permissionMode,
          permissions: input.permissions,
        })
      : void 0;
    if (input.bindings) {
      await this.validation.validateUpdate({
        input,
        bindings: input.bindings,
        ownerUserId: existing.userId,
        permissions,
      });
    }

    const effectiveBindings =
      input.bindings === void 0
        ? void 0
        : await this.grants.writeBindings({
            apiKeyId: input.id,
            organizationId: input.organizationId,
            bindings: input.bindings,
            permissions,
            actor: actor(input.callerUserId),
            caller: grantCaller({ userId: input.callerUserId, apiKeyId: input.callerApiKeyId }),
            replace: true,
          });

    const updated = await this.repository.update({
      id: input.id,
      name: input.name,
      description: input.description,
      permissionMode: input.permissionMode,
      grants: effectiveBindings,
    });
    await this.answers.forget({ lookupId: existing.lookupId, revoked: false });

    return publicApiKey(await this.bindings.attachOne(updated));
  }

  /** Sets revokedAt, then a refusal as the key's shared answer: dead on every pod at once. */
  async revoke(input: RevokeApiKeyInput): Promise<ApiKey> {
    const existing = await this.getInOrganization(input.id, input.organizationId);
    if (isSystemApiKey(existing)) {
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

    return this.retire({ existing, input });
  }

  /**
   * Retires a key the platform minted for itself, which no customer path may touch: the same
   * steps as `revoke`, past its system-managed guard. Answers false for one already gone.
   */
  async revokeSystemManaged(input: {
    id: string;
    organizationId: string;
    callerUserId: string | null;
    cause: ApiKeyRevocationCause;
  }): Promise<boolean> {
    const existing = await this.repository.findByIdInOrganization(input);
    if (!existing || !existing.isSystemManaged || existing.revokedAt) return false;

    await this.retire({
      existing: await this.bindings.attachOne(existing),
      input: { ...input, callerIsAdmin: true, cascadeToChildren: false },
    });
    return true;
  }

  private async retire({
    existing,
    input,
  }: {
    existing: StoredApiKey;
    input: RevokeApiKeyInput;
  }): Promise<ApiKey> {
    // The row first, then the shared answer, then the grants: a failure part-way leaves a key
    // that is refused, never one that is live with its grants gone.
    const cause = input.cause ?? "user";
    const revoked = publicApiKey({
      ...(await this.repository.revoke({
        id: input.id,
        organizationId: input.organizationId,
        cause,
      })),
      grants: existing.grants,
    });
    await this.answers.forget({ lookupId: existing.lookupId, revoked: true });
    await this.released.release({
      key: existing,
      callerUserId: input.callerUserId,
      awaitProjection: input.awaitProjection,
    });

    if (input.cascadeToChildren ?? true) {
      await this.revokeChildren({
        parentApiKeyId: input.id,
        organizationId: input.organizationId,
        callerUserId: input.callerUserId,
        cause,
      });
    }

    return revoked;
  }

  /**
   * Suspension (ADR-209): one fenced statement revokes the person's keys and every key of the
   * organizations named, then each key's answer is forgotten and its grants released, as `retire`
   * does after its row. A grant left behind is logged: the key is already refused.
   */
  async revokeForSuspension(input: {
    userId: string;
    organizationIds: readonly string[];
  }): Promise<{ revoked: number }> {
    const revoked = await this.repository.revokeForSuspension({ ...input, cause: "suspended" });
    for (const key of revoked) {
      await this.answers.forget({ lookupId: key.lookupId, revoked: true });
    }
    await this.released.releaseEach({
      keys: revoked,
      attach: (keys) => this.bindings.attach(keys),
    });
    return { revoked: revoked.length };
  }

  /** Best effort: retires the live keys minted under one key as an admin and counts them. */
  async revokeChildren({
    parentApiKeyId,
    organizationId,
    callerUserId,
    cause,
  }: {
    parentApiKeyId: string;
    organizationId: string;
    callerUserId: string | null;
    cause: ApiKeyRevocationCause;
  }): Promise<number> {
    let children: { id: string }[];
    try {
      children = await this.repository.findLiveChildren({ parentApiKeyId, organizationId });
    } catch (err) {
      logger.warn(
        { err, parentApiKeyId, organizationId },
        "could not read the keys minted under a revoked key",
      );
      return 0;
    }

    // A person's revoke of the parent is no decision about each child: the children record that
    // their session went. Every other cause describes the session itself and passes down.
    const childCause: ApiKeyRevocationCause = cause === "user" ? "session" : cause;

    let revoked = 0;
    for (const child of children) {
      try {
        await this.revoke({
          id: child.id,
          callerUserId,
          callerIsAdmin: true,
          organizationId,
          awaitProjection: false,
          cause: childCause,
          cascadeToChildren: false,
        });
        revoked += 1;
      } catch (err) {
        if (err instanceof ApiKeyAlreadyRevokedError) continue;
        logger.warn(
          { err, apiKeyId: child.id, parentApiKeyId },
          "could not retire a key minted under a revoked key",
        );
      }
    }
    return revoked;
  }

  private async getInOrganization(id: string, organizationId: string): Promise<StoredApiKey> {
    const row = await this.repository.findByIdInOrganization({ id, organizationId });
    if (!row) {
      throw new ApiKeyNotFoundError(id);
    }

    return this.bindings.attachOne(row);
  }
}
