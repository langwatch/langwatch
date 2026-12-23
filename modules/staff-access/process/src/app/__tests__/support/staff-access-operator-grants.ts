/**
 * The platform-operator grants as the real authz module holds them, over memory stores and its own
 * pipeline on an in-memory event store, so a grant or revoke is folded before the next read. ops's
 * list adds names as ops does; its service is not exported from @langwatch/ops-process.
 */
import type { LedgerActor } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { authzProcessModule } from "@langwatch/authz-process";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { OpsPlatformOperator } from "@langwatch/ops-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";

const AUTHZ_CONFIG = {
  authz: {
    epochCacheEnabled: false,
    demoProjectId: undefined,
    demoProjectUserId: undefined,
    demoProjectSlug: undefined,
    personalProjectsSealedOrganizationIds: [],
  },
};

const ACTOR: LedgerActor = { type: "system", id: "system:staff-access-test" };

/** How each person is named when ops resolves them; anyone else has no name. */
const NAMES: Readonly<Record<string, string>> = { user_olivia: "Olivia", user_pedro: "Pedro" };

export type OperatorGrants = Readonly<{
  /** ops's list: authz's live holders, oldest first, each with a name and an address. */
  list(): Promise<OpsPlatformOperator[]>;
  /** Revokes the person's grant through authz, as the Operators page does. */
  revoke(userId: string): Promise<void>;
  /** Grants the person the role through authz, as the Operators page does. */
  grant(userId: string): Promise<void>;
}>;

/**
 * Seams on the call ops makes to authz for the holders. authz builds its memory store inside its
 * own install with no fault switch, so an unreachable store is stood in for at that call.
 */
export type OperatorGrantReads = {
  /** authz cannot answer the read: it fails as an unreachable grant store would. */
  unreadable: boolean;
  /** Runs as authz is asked for the holders, before it answers. */
  onRead: (() => void) | null;
};

async function installAuthz(): Promise<AuthzApi> {
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const runtime = await createApp({ role: "worker" })
    .withModules([authzProcessModule])
    .withConfig(AUTHZ_CONFIG)
    .withStores(memoryStores())
    .withEventing(eventing)
    .provide({})
    .boot();
  return runtime.service(AuthzApi);
}

/** Installs authz on first use and grants `holders` the role through it, oldest first. */
export function operatorGrants({
  holders,
  reads,
}: {
  holders: readonly string[];
  reads: OperatorGrantReads;
}): OperatorGrants {
  let installed: Promise<AuthzApi> | undefined;
  const authz = () => {
    installed ??= installAuthz().then(async (api) => {
      for (const userId of holders) {
        await api.grantPlatformOperator({
          principal: { type: "user", id: userId },
          caller: { type: "system" },
          actor: ACTOR,
        });
      }
      return api;
    });
    return installed;
  };

  return {
    async list() {
      const api = await authz();
      if (reads.unreadable) throw new Error("the grant store is unreachable");
      reads.onRead?.();
      const held = await api.listPlatformOperators();
      return held.map((holder) => ({
        ...holder,
        name: NAMES[holder.userId] ?? null,
        email: `${holder.userId}@langwatch.test`,
      }));
    },
    async grant(userId) {
      const api = await authz();
      await api.grantPlatformOperator({
        principal: { type: "user", id: userId },
        caller: { type: "system" },
        actor: ACTOR,
      });
    },
    async revoke(userId) {
      const api = await authz();
      const held = await api.listPlatformOperators();
      const grant = held.find((holder) => holder.userId === userId);
      if (!grant) throw new Error(`${userId} holds no platform-operator grant to revoke`);
      await api.revokePlatformOperator({
        grantId: grant.grantId,
        caller: { type: "system" },
        actor: ACTOR,
      });
    },
  };
}
