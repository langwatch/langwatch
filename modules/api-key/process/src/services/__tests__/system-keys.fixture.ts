/**
 * System keys over memory with the real authz module behind them: grants and custom roles are
 * defined, attached, read and removed by authz itself, so a test asserts on what is left.
 */
import { LANGY_SESSION_API_KEY_NAME } from "@langwatch/api-key-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { authzProcessModule } from "@langwatch/authz-process";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type Instant, nowInstant } from "@langwatch/time";

import { ApiKeyModule } from "../../app/api-key.app.ts";
import { MemoryApiKeyChannels } from "../../channels/memory/memory.api-key.channels.ts";
import { MemoryApiKeyRepositories } from "../../repositories/memory/memory.api-key.repositories.ts";

const ORGANIZATION = "org_acme";
const SYSTEM_ACTOR = { type: "system" as const, id: null };

type SeededKey = {
  name?: string;
  organizationId?: string;
  expiresAt?: Instant | null;
  systemManaged?: boolean;
  /** Written revoked and waiting for `activate`, as a mint leaves it until its grants land. */
  pending?: boolean;
  revoked?: boolean;
};

type FailingCall = {
  operation: "listApiKeyBindings" | "deleteRole" | "revokeBindingsWhere";
  organizationId: string;
};

/** The real authz, where the next call named by `failNext` fails before it reaches authz. */
function withOutages(authz: AuthzApi) {
  let failing: FailingCall | null = null;
  const roleDeletionWaits: unknown[] = [];
  const outages = new Proxy(authz, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property);
      if (typeof member !== "function") return member;
      return (...args: { organizationId?: string; awaitProjection?: boolean }[]) => {
        if (property === "deleteRole") roleDeletionWaits.push(args[0]?.awaitProjection);
        if (failing?.operation === property && failing.organizationId === args[0]?.organizationId) {
          failing = null;
          return Promise.reject(new Error("authz unavailable"));
        }
        return Reflect.apply(member, target, args);
      };
    },
  });
  return {
    authz: outages,
    roleDeletionWaits,
    failNext: (call: FailingCall) => {
      failing = call;
    },
  };
}

async function realAuthz() {
  const runtime = await createApp({ role: "worker" })
    .withModules([authzProcessModule])
    .withConfig({
      authz: {
        epochCacheEnabled: false,
        demoProjectId: undefined,
        demoProjectUserId: undefined,
        demoProjectSlug: undefined,
      },
    })
    .withStores(memoryStores())
    .withEventing(
      new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        processStore: InMemoryProcessStore.createForTesting(),
      }),
    )
    .provide({})
    .boot();
  return { authz: runtime.service(AuthzApi), stop: () => runtime.stop() };
}

export async function systemKeysOverMemory() {
  const { authz: real, stop } = await realAuthz();
  const { authz, failNext, roleDeletionWaits } = withOutages(real);
  const repositories = MemoryApiKeyRepositories.create();
  const app = await ApiKeyModule.create({
    repositories,
    dependencies: {
      authorization: authz,
      organizations: createApiFixture<OrganizationApi>(),
      projects: createApiFixture<ProjectApi>(),
    },
    secrets: SecretsResolver.over(
      SecretsChain.start({ environment: { API_KEY_PEPPER: "pepper" } }).withEnv(),
    ).scopeTo("api-key", Object.values(ApiKeyModule.secrets)),
    channels: MemoryApiKeyChannels.create(),
    config: { docsOrigins: void 0, isSaas: true, publicBaseUrl: "https://app.langwatch.test" },
  });
  let seeded = 0;

  /** A key row holding one project grant through a custom role of its own, as a mint writes it. */
  async function key({
    name = LANGY_SESSION_API_KEY_NAME,
    organizationId = ORGANIZATION,
    expiresAt = null,
    systemManaged = true,
    pending = false,
    revoked = false,
  }: SeededKey = {}) {
    seeded += 1;
    const row = await repositories.apiKeys.create({
      name,
      description: null,
      lookupId: `lookup-${seeded}`,
      hashedSecret: "hashed",
      permissionMode: "restricted",
      userId: null,
      createdByUserId: null,
      organizationId,
      expiresAt,
      ingestSourceType: null,
      ingestionTemplateId: null,
      isSystemManaged: systemManaged,
      startsDisabled: pending,
      grants: [],
    });
    const roleId = `role-${row.id}`;
    await authz.defineRole({
      organizationId,
      roleId,
      name: `apikey:${row.id}`,
      permissions: ["traces:view"],
      kind: "system_api_key",
      actor: SYSTEM_ACTOR,
    });
    await authz.attachBindings({
      organizationId,
      bindings: [
        {
          bindingId: `grant-${row.id}`,
          principal: { apiKeyId: row.id },
          role: "CUSTOM",
          customRoleId: roleId,
          scopeType: "PROJECT",
          scopeId: `project-${organizationId}`,
        },
      ],
      caller: { type: "system" },
      actor: SYSTEM_ACTOR,
      source: "grants-service",
      onDuplicate: "skip",
    });
    if (revoked) await repositories.apiKeys.revoke({ id: row.id, organizationId, cause: "user" });
    return { id: row.id, organizationId, roleId };
  }

  type Key = Awaited<ReturnType<typeof key>>;

  /** What authz still holds for one key: its grants' ids and its live custom role's id. */
  async function heldBy({ id, organizationId, roleId }: Key) {
    const bindings = await authz.listApiKeyBindings({ organizationId, apiKeyIds: [id] });
    const roles = await authz.findRolePermissions({ organizationId, roleIds: [roleId] });
    return { grants: bindings.map((row) => row.id), roles: roles.map((row) => row.id) };
  }

  return {
    authz,
    failNext,
    /** The `awaitProjection` each `deleteRole` was sent with, in call order. */
    roleDeletionWaits,
    repositories,
    app,
    key,
    heldBy,
    /** What {@link key} gave a key, before any release. */
    allOf: ({ id, roleId }: Key) => ({ grants: [`grant-${id}`], roles: [roleId] }),
    revokedAt: async ({ id }: Key) =>
      (await repositories.apiKeys.findById({ id }))?.revokedAt ?? null,
    anHourAgo: () => nowInstant().subtract({ hours: 1 }),
    inAnHour: () => nowInstant().add({ hours: 1 }),
    stop,
  };
}

export type SystemKeysOverMemory = Awaited<ReturnType<typeof systemKeysOverMemory>>;

export const NOTHING_HELD = { grants: [], roles: [] };
