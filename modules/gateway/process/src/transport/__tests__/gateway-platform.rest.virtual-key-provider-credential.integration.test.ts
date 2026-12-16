/**
 * A virtual key's own provider credential over the real application on its memory twins: the
 * REST surface writes and reads it, the materialiser builds the gateway bundle from the same rows.
 * @vitest-environment node
 * @see modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import { describe, expect, it } from "vitest";

import {
  anthropicCredential,
  createKeyWithCredential,
  CUSTOMER_SECRET,
  mounted,
  OWN_PROJECT,
  PROJECT_SECRET,
  projectProvider,
  REPLACED_SECRET,
} from "./virtual-key-provider-credential.fixture.ts";

describe("a virtual key's own provider credential", () => {
  describe("when a key is created with one", () => {
    /** @scenario Creating a key with its own credential never returns the secret */
    it("answers the kind and models on create, get and list, and never the secret", async () => {
      const { call, store, auditRows } = await mounted();

      const { created, id } = await createKeyWithCredential(call);
      const read = await call("GET", `/virtual-keys/${id}`);
      const listed = await call("GET", "/virtual-keys");

      expect(created.body.virtual_key?.provider_credential).toMatchObject({
        kind: "anthropic",
        base_url: null,
        models: ["claude-sonnet-4-5"],
      });
      expect(read.body.virtual_key?.provider_credential?.kind).toBe("anthropic");
      expect(listed.body.data?.[0]?.provider_credential?.kind).toBe("anthropic");
      for (const answer of [created.text, read.text, listed.text]) {
        expect(answer).not.toContain(CUSTOMER_SECRET);
      }
      expect(JSON.stringify(auditRows)).not.toContain(CUSTOMER_SECRET);
      expect(
        JSON.stringify(store.auditEntries, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value,
        ),
      ).not.toContain(CUSTOMER_SECRET);
    });
  });

  describe("when the gateway asks for the configuration of a key with its own credential", () => {
    /** @scenario A key with its own credential routes only to it */
    it("ships that credential as the only provider, without the project's", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call);

      const bundle = await bundleOf(id);

      expect(bundle.providers).toHaveLength(1);
      expect(bundle.providers[0]).toMatchObject({
        id: `vkcred_${id}`,
        type: "anthropic",
        handle: "anthropic",
        credentials: { api_key: CUSTOMER_SECRET },
        models: ["claude-sonnet-4-5"],
      });
      expect(bundle.models_allowed).toEqual(["claude-sonnet-4-5"]);
      expect(JSON.stringify(bundle)).not.toContain(projectProvider.id);
      expect(JSON.stringify(bundle)).not.toContain(PROJECT_SECRET);
    });

    /** @scenario A key's own credential is addressed by its kind */
    it("ships an OpenRouter credential as an OpenAI-compatible endpoint addressed by its kind", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, {
        provider_credential: { kind: "openrouter", api_key: CUSTOMER_SECRET },
      });

      const bundle = await bundleOf(id);

      expect(bundle.providers).toHaveLength(1);
      expect(bundle.providers[0]).toMatchObject({ type: "custom", handle: "openrouter" });
      expect(JSON.stringify(bundle.providers[0])).toContain("https://openrouter.ai/api/v1");
      expect(JSON.stringify(bundle.providers[0])).toContain(CUSTOMER_SECRET);
    });
  });

  describe("when a second key in the same project has no credential of its own", () => {
    /** @scenario Another key in the same project never reaches a key's own credential */
    it("routes the second key to the project's provider and never to the first key's credential", async () => {
      const { call, bundleOf } = await mounted();
      const { id: ownId } = await createKeyWithCredential(call);
      const other = await call("POST", "/virtual-keys", {
        body: {
          name: "another-agent",
          scopes: [{ scope_type: "project", scope_id: OWN_PROJECT }],
          routing_mode: "fallback_all",
        },
      });

      const bundle = await bundleOf(other.body.virtual_key?.id ?? "");

      expect(bundle.providers.map((slot) => slot.id)).toEqual([projectProvider.id]);
      expect(bundle.providers[0]?.credentials).toEqual({ api_key: PROJECT_SECRET });
      expect(JSON.stringify(bundle)).not.toContain(CUSTOMER_SECRET);
      expect(JSON.stringify(bundle)).not.toContain(ownId);
    });
  });

  describe("when the credential is replaced", () => {
    /** @scenario Replacing the credential keeps the key, its budget and its spend */
    it("keeps the key id and its blocking budget, and ships only the new secret", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, {
        budget: { limit_usd: "5", window: "month", on_breach: "block" },
      });
      const budgetBefore = (await bundleOf(id)).budgets;

      const replaced = await call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: anthropicCredential(REPLACED_SECRET) },
      });
      const bundle = await bundleOf(id);

      expect(replaced.status).toBe(200);
      expect(replaced.body.virtual_key?.id).toBe(id);
      expect(replaced.text).not.toContain(REPLACED_SECRET);
      expect(budgetBefore).toHaveLength(1);
      expect(bundle.budgets).toEqual(budgetBefore);
      expect(bundle.budgets[0]).toMatchObject({ on_breach: "block" });
      expect(bundle.providers[0]?.credentials).toEqual({ api_key: REPLACED_SECRET });
      expect(JSON.stringify(bundle)).not.toContain(CUSTOMER_SECRET);
    });
  });

  describe("when the key is updated", () => {
    /** @scenario Clearing the credential is explicit */
    it("keeps the credential when the update names none, and clears it on null", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, { routing_mode: "fallback_all" });

      const renamed = await call("PATCH", `/virtual-keys/${id}`, { body: { name: "renamed" } });
      const kept = await bundleOf(id);
      const cleared = await call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: null },
      });
      const afterClear = await bundleOf(id);

      expect(renamed.body.virtual_key?.provider_credential?.kind).toBe("anthropic");
      expect(kept.providers.map((slot) => slot.id)).toEqual([`vkcred_${id}`]);
      expect(cleared.body.virtual_key?.provider_credential).toBeNull();
      expect(afterClear.providers.map((slot) => slot.id)).toEqual([projectProvider.id]);
      expect(JSON.stringify(afterClear)).not.toContain(CUSTOMER_SECRET);
    });
  });

  describe("when a key with its own credential is revoked", () => {
    /** @scenario Revoking a key deletes its credential */
    it("answers it revoked without a credential and stores the secret nowhere", async () => {
      const { call, store } = await mounted();
      const { id } = await createKeyWithCredential(call);

      const revoked = await call("POST", `/virtual-keys/${id}/revoke`);

      expect(revoked.status).toBe(200);
      expect(revoked.body.virtual_key).toMatchObject({
        status: "revoked",
        provider_credential: null,
      });
      expect(store.providerCredentials.has(id)).toBe(false);
    });

    /** @scenario Revoking again deletes a credential an earlier revoke left behind */
    it("deletes a left credential on a second revoke and keeps the first revocation time", async () => {
      const { call, store, repositories } = await mounted();
      const { id } = await createKeyWithCredential(call);
      const key = { id, organizationId: "org_1" };
      const held = store.providerCredentials.get(id);
      const summary = store.virtualKeys.get(id)?.providerCredential ?? null;
      await call("POST", `/virtual-keys/${id}/revoke`);
      const first = await repositories.virtualKeys.findById(key);
      if (!held || !first) throw new Error("the key was not stored");
      store.providerCredentials.set(id, held);
      store.virtualKeys.set(id, {
        ...first,
        providerCredential: summary,
        hasProviderCredential: true,
      });

      const again = await call("POST", `/virtual-keys/${id}/revoke`);
      const after = await repositories.virtualKeys.findById(key);

      expect(again.body.virtual_key?.provider_credential).toBeNull();
      expect(store.providerCredentials.has(id)).toBe(false);
      expect(after?.revokedAt?.toString()).toBe(first.revokedAt?.toString());
    });
  });
});
