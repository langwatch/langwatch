/**
 * The api-key module installed for real over its memory stores, with the authz module as its
 * peer: the keys an `api-key:rotate` session reads and changes are the module's own (ADR-220).
 */
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { apiKeyProcessModule } from "@langwatch/api-key-process";
import { AuthzApi } from "@langwatch/authz-contract";
import { authzProcessModule } from "@langwatch/authz-process";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess, createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

/** `ApiKeyApi` over memory stores, with `stop` to end both runtimes after the test. */
export async function apiKeysInMemory() {
  const authz = await createApp({ role: "worker" })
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
  const secrets = SecretsResolver.over(
    SecretsChain.start({ environment: { API_KEY_PEPPER: "pepper" } }).withEnv(),
  );
  const apiKeys = await bootInstalledProcess({
    role: "api",
    modules: [apiKeyProcessModule],
    config: {
      "api-key": { docsOrigins: undefined, isSaas: true, publicBaseUrl: "https://app.test" },
    },
    stores: memoryStores(),
    secrets: (owner, declared) => secrets.scopeTo(owner, declared),
    peers: [
      testPeer({ token: AuthzApi, instance: authz.service(AuthzApi) }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
    ],
  });
  return {
    apiKeys: apiKeys.service(ApiKeyApi),
    stop: async () => {
      await apiKeys.stop();
      await authz.stop();
    },
  };
}
