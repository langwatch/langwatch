import {
  ApiKeyPermissionDeniedError,
  WORKFLOW_RUN_API_KEY_NAME,
  mintRunKeyInputSchema,
  type CreateApiKeyInput,
  type MintRunKeyInput,
} from "@langwatch/api-key-contract";
import { type AuthzApi, type AuthzPrincipalRef } from "@langwatch/authz-contract";
import type { SharedCredentialStore } from "@langwatch/secrets/shared-credential";
import { nowInstant, toDate, type Instant } from "@langwatch/time";

import {
  isRunKeyReusable,
  missingRunPermissions,
  runKeyCacheKey,
  runKeyLifetimeMs,
} from "../rules/run-key.rules.ts";
import type { SharedKeyMintService } from "./shared-key-mint.service.ts";

type HeldRunKey = { token: string; expiresAtMs: number };

/**
 * The one place a run's key is minted (ARCHITECTURE.md §10): the starter's or the starting key's,
 * capped by what they hold, or ownerless (the system) for a run nobody started. Shared per (user,
 * key, project, permissions) while it covers the caller's floor, a scenario run's never (ADR-228).
 */
export class RunKeyMintService {
  static create(options: {
    sharedKeys: SharedKeyMintService;
    authz: Pick<AuthzApi, "getScope" | "effectivePermissions">;
    held: SharedCredentialStore;
  }): RunKeyMintService {
    return new RunKeyMintService(options);
  }

  // ponytail: one entry per user, project and permission set, replaced on re-mint; no eviction.
  readonly #held = new Map<string, Promise<HeldRunKey>>();

  private constructor(
    private readonly options: {
      sharedKeys: SharedKeyMintService;
      authz: Pick<AuthzApi, "getScope" | "effectivePermissions">;
      held: SharedCredentialStore;
    },
  ) {}

  async mintRunKey(rawInput: MintRunKeyInput): Promise<string> {
    const input = mintRunKeyInputSchema.parse(rawInput);
    const organizationId = await this.checkStarter(input);
    const cacheKey = runKeyCacheKey(input);
    // A scenario run's key is minted once for that run, so holding it here would only grow.
    if (input.scenarioRun) return (await this.mint({ ...input, organizationId, cacheKey })).token;
    // No await between finding the entry empty and setting it, so runs starting together share
    // one mint.
    for (let existing = this.#held.get(cacheKey); existing; existing = this.#held.get(cacheKey)) {
      const held = await existing.catch(() => undefined);
      const nowMs = nowInstant().epochMilliseconds;
      const { minRemainingMs } = input;
      if (held && isRunKeyReusable({ expiresAtMs: held.expiresAtMs, nowMs, minRemainingMs })) {
        return held.token;
      }
      if (this.#held.get(cacheKey) === existing) {
        this.#held.delete(cacheKey);
        break;
      }
    }

    const pending = this.mint({ ...input, organizationId, cacheKey });
    this.#held.set(cacheKey, pending);
    try {
      return (await pending).token;
    } catch (error) {
      if (this.#held.get(cacheKey) === pending) this.#held.delete(cacheKey);
      throw error;
    }
  }

  // Runs on every request, cached key or not, so a starter who lost a permission is refused
  // before the run rather than at the door partway through it. The starter and the key they
  // started it with must each hold every permission: the narrower wins. Answers the organization.
  private async checkStarter(input: MintRunKeyInput): Promise<string> {
    const scope = await this.options.authz.getScope({ projectId: input.projectId });
    if (scope.type !== "project") throw new ApiKeyPermissionDeniedError("traces:create");
    const principals: AuthzPrincipalRef[] = [];
    if (input.userId !== null) principals.push({ type: "user", id: input.userId });
    if (input.callerApiKeyId) principals.push({ type: "apiKey", id: input.callerApiKeyId });
    for (const principal of principals) {
      const held = await this.options.authz.effectivePermissions({ principal, scope });
      const [missing] = missingRunPermissions({ needed: input.permissions, held });
      if (missing !== undefined) throw new ApiKeyPermissionDeniedError(missing);
    }

    return scope.organizationId;
  }

  private async mint(
    input: MintRunKeyInput & { organizationId: string; cacheKey: string },
  ): Promise<HeldRunKey> {
    const { minRemainingMs } = input;
    const shared = await this.options.sharedKeys.mint({
      store: this.options.held,
      address: { tenantId: input.projectId, contentKey: input.cacheKey },
      newExpiresAt: () => nowInstant().add({ milliseconds: runKeyLifetimeMs(minRemainingMs) }),
      keyFor: (expiresAt) => createInput({ input, expiresAt }),
      reusable: ({ expiresAtMs }) =>
        isRunKeyReusable({ expiresAtMs, nowMs: nowInstant().epochMilliseconds, minRemainingMs }),
    });
    return { token: shared.token, expiresAtMs: shared.expiresAtMs };
  }
}

/** The run's key: restricted to what the run needs, bound to its project, expiring by itself. */
function createInput({
  input,
  expiresAt,
}: {
  input: MintRunKeyInput & { organizationId: string };
  expiresAt: Instant;
}): CreateApiKeyInput {
  return {
    isSystemManaged: true,
    name: WORKFLOW_RUN_API_KEY_NAME,
    description:
      "Short-lived key for one run's calls back into LangWatch. Carries only what the run " +
      "uses and expires by itself.",
    userId: input.userId,
    createdByUserId: input.userId,
    // A child of the key that started the run: it dies with it, and is never the system's.
    parentApiKeyId: input.callerApiKeyId ?? null,
    organizationId: input.organizationId,
    permissionMode: "restricted",
    permissions: [...input.permissions],
    bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: input.projectId }],
    expiresAt: toDate(expiresAt),
    ...(input.scenarioRun
      ? {
          scenarioRunId: input.scenarioRun.runId,
          scenarioRunTargetType: input.scenarioRun.targetType,
        }
      : {}),
  };
}
