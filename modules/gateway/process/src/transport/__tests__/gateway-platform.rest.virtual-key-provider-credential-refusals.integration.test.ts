/**
 * What a virtual key's own provider credential refuses: who may write it, which endpoints it may
 * name, and what a key ships when its credential will not open.
 * @vitest-environment node
 * @see modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import { describe, expect, it } from "vitest";

import {
  anthropicCredential,
  createKeyWithCredential,
  CUSTOMER_SECRET,
  mounted,
  ORGANIZATION_ID,
  OWN_PROJECT,
  PROJECT_SECRET,
  projectProvider,
  REPLACED_SECRET,
} from "./virtual-key-provider-credential.fixture.ts";

describe("a virtual key's own provider credential, refused", () => {
  describe("when the caller may manage keys but not model providers", () => {
    /** @scenario Writing a key's own credential needs provider manage */
    it("refuses to create or set a credential, and still renames the key", async () => {
      const member = await mounted();
      const { id } = await createKeyWithCredential(member.call);
      member.deny("gatewayProviders:manage");

      const created = await member.call("POST", "/virtual-keys", {
        body: {
          name: "redirected",
          scopes: [{ scope_type: "project", scope_id: OWN_PROJECT }],
          provider_credential: anthropicCredential(REPLACED_SECRET),
        },
      });
      const replaced = await member.call("PATCH", `/virtual-keys/${id}`, {
        body: {
          provider_credential: { kind: "openai-compatible", base_url: "https://acme.example/v1" },
        },
      });
      const cleared = await member.call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: null },
      });
      const renamed = await member.call("PATCH", `/virtual-keys/${id}`, {
        body: { name: "renamed" },
      });

      expect(created.status).toBe(403);
      expect(replaced.status).toBe(403);
      expect(cleared.status).toBe(403);
      expect(renamed.status).toBe(200);
      expect(member.store.providerCredentials.get(id)?.customKeys).toEqual({
        ANTHROPIC_API_KEY: CUSTOMER_SECRET,
      });
      expect([...member.store.virtualKeys.values()].map((key) => key.name)).toEqual(["renamed"]);
    });
  });

  describe("when the credential names an endpoint the outbound address policy refuses", () => {
    /** @scenario A credential endpoint the outbound address policy refuses is refused on write */
    it("answers 400 naming the field and creates no key", async () => {
      const { call, store } = await mounted();

      const created = await call("POST", "/virtual-keys", {
        body: {
          name: "metadata",
          scopes: [{ scope_type: "project", scope_id: OWN_PROJECT }],
          provider_credential: {
            kind: "openai-compatible",
            base_url: "http://169.254.169.254/latest",
            api_key: CUSTOMER_SECRET,
          },
        },
      });

      expect(created.status).toBe(400);
      expect(created.text).toContain("virtual_key_provider_credential_destination_refused");
      expect(created.text).toContain("base_url");
      expect(created.text).not.toContain(CUSTOMER_SECRET);
      expect(store.virtualKeys.size).toBe(0);
    });
  });

  describe("when the stored credential will not open or does not read", () => {
    /** @scenario A credential that will not open dispatches to nothing */
    it("ships no provider at all, and none of the project's", async () => {
      const { call, store, bundleOf } = await mounted();
      const { id: sealed } = await createKeyWithCredential(call);
      const { id: unreadable } = await createKeyWithCredential(call, { name: "unreadable" });
      store.providerCredentials.delete(sealed);
      const record = store.virtualKeys.get(unreadable)!;
      store.virtualKeys.set(unreadable, {
        ...record,
        providerCredential: null,
        hasProviderCredential: true,
      });
      store.providerCredentials.delete(unreadable);

      for (const id of [sealed, unreadable]) {
        const bundle = await bundleOf(id);
        expect(bundle.providers).toEqual([]);
        expect(JSON.stringify(bundle)).not.toContain(projectProvider.id);
        expect(JSON.stringify(bundle)).not.toContain(PROJECT_SECRET);
      }
    });
  });

  describe("when staff read the dispatch chain of a key with its own credential", () => {
    /** @scenario The staff dispatch chain shows only the key's own credential */
    it("lists the key's own credential as an OpenAI-compatible provider and nothing else", async () => {
      const { call, repositories, store, materialiser } = await mounted();
      const { id } = await createKeyWithCredential(call, {
        provider_credential: { kind: "openrouter", api_key: CUSTOMER_SECRET },
      });
      const key = await repositories.virtualKeys.findById({ id, organizationId: ORGANIZATION_ID });
      const record = store.virtualKeys.get(id)!;
      store.virtualKeys.set(id, {
        ...record,
        providerCredential: null,
        hasProviderCredential: true,
      });
      const unreadable = await repositories.virtualKeys.findById({
        id,
        organizationId: ORGANIZATION_ID,
      });

      const chain = await materialiser.dispatchChain(key!);
      const unreadableChain = await materialiser.dispatchChain(unreadable!);

      expect(chain.chain).toEqual([{ modelProviderId: `vkcred_${id}`, provider: "custom" }]);
      expect(chain.routingExcluded).toEqual([]);
      expect(chain.accessExcluded).toEqual([]);
      expect(JSON.stringify(chain)).not.toContain(CUSTOMER_SECRET);
      expect(unreadableChain.chain).toEqual([]);
    });
  });

  describe("when a caller changes the models list it created a key with", () => {
    it("keeps the stored summary as it was written", async () => {
      const { repositories } = await mounted();
      const models = ["model-a"];
      const created = await repositories.virtualKeys.create({
        id: "vk_detached",
        organizationId: ORGANIZATION_ID,
        name: "detached",
        hashedSecret: "hash",
        displayPrefix: "vk-lw-detached",
        config: {},
        createdById: "user_1",
        scopes: [{ scopeType: "PROJECT", scopeId: OWN_PROJECT }],
        providerCredential: {
          kind: "anthropic",
          provider: "anthropic",
          baseUrl: null,
          models,
          customKeys: { ANTHROPIC_API_KEY: CUSTOMER_SECRET },
        },
      });
      models.push("model-b");
      created.providerCredential?.models?.push("model-c");

      const read = await repositories.virtualKeys.findById({
        id: "vk_detached",
        organizationId: ORGANIZATION_ID,
      });

      expect(read?.providerCredential?.models).toEqual(["model-a"]);
    });
  });
});
