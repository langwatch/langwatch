/**
 * The address of a virtual key's own OpenAI credential: set on create, shown on reads, changed
 * together with the key, and shipped to the gateway.
 * @vitest-environment node
 * @see modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import { describe, expect, it } from "vitest";

import {
  createKeyWithCredential,
  mounted,
  OWN_PROJECT,
} from "./virtual-key-provider-credential.fixture.ts";

const EU_ADDRESS = "https://eu.api.openai.com/v1";
const US_ADDRESS = "https://us.api.openai.com/v1";
const OPENAI_SECRET = "sk-customer-openai-secret";

const openaiCredential = (base_url?: string) => ({
  kind: "openai",
  api_key: OPENAI_SECRET,
  ...(base_url ? { base_url } : {}),
});

describe("a virtual key's own OpenAI credential", () => {
  describe("when the credential names an address", () => {
    /** @scenario An OpenAI credential can name the address it calls */
    it("ships OpenAI at that address and shows the address on reads", async () => {
      const { call, bundleOf } = await mounted();
      const { created, id } = await createKeyWithCredential(call, {
        provider_credential: openaiCredential(EU_ADDRESS),
      });

      const read = await call("GET", `/virtual-keys/${id}`);
      const bundle = await bundleOf(id);

      expect(bundle.providers).toHaveLength(1);
      expect(bundle.providers[0]).toMatchObject({
        type: "openai",
        handle: "openai",
        base_url: EU_ADDRESS,
        credentials: { api_key: OPENAI_SECRET },
      });
      for (const answer of [created, read]) {
        expect(answer.body.virtual_key?.provider_credential).toMatchObject({
          kind: "openai",
          base_url: EU_ADDRESS,
        });
        expect(answer.text).not.toContain(OPENAI_SECRET);
      }
    });
  });

  describe("when the address changes", () => {
    /** @scenario Changing the address of an OpenAI credential takes the key again */
    it("refuses the address alone and takes it with the key", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, {
        provider_credential: openaiCredential(EU_ADDRESS),
      });

      const addressOnly = await call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: { kind: "openai", base_url: US_ADDRESS } },
      });
      const unchanged = await bundleOf(id);
      const withKey = await call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: openaiCredential(US_ADDRESS) },
      });
      const changed = await bundleOf(id);

      expect(addressOnly.status).toBe(422);
      expect(addressOnly.text).toContain("api_key");
      expect(unchanged.providers[0]).toMatchObject({ base_url: EU_ADDRESS });
      expect(withKey.status).toBe(200);
      expect(changed.providers[0]).toMatchObject({
        base_url: US_ADDRESS,
        credentials: { api_key: OPENAI_SECRET },
      });
    });
  });

  describe("when the outbound address policy refuses the address", () => {
    /** @scenario An OpenAI address the outbound address policy refuses is refused on write */
    it("answers 400 naming base_url and creates no key", async () => {
      const { call, store } = await mounted();

      const created = await call("POST", "/virtual-keys", {
        body: {
          name: "private-address",
          scopes: [{ scope_type: "project", scope_id: OWN_PROJECT }],
          provider_credential: openaiCredential("https://169.254.169.254/v1"),
        },
      });

      expect(created.status).toBe(400);
      expect(created.text).toContain("virtual_key_provider_credential_destination_refused");
      expect(created.text).toContain("base_url");
      expect(created.text).not.toContain(OPENAI_SECRET);
      expect(store.virtualKeys.size).toBe(0);
    });
  });
});
