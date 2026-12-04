/** @see modules/staff-access/specs/staff-access-functions-providers.feature */
import { createHash } from "node:crypto";

import type { ModelProvider } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { fingerprintCredential, opsFactsOf } from "../model-provider-ops.rules.ts";

const KEY = "fake-key-one";

/** The fingerprint text, or null when no field holds a value. */
function fingerprintOf(customKeys: Record<string, unknown> | null): string | null {
  const credential = fingerprintCredential(customKeys);
  return credential.kind === "fingerprint" ? credential.fingerprint : null;
}
const ROTATED = "fake-key-two";

function row(overrides: Partial<ModelProvider>): ModelProvider {
  return {
    id: "mp_1",
    organizationId: "org_acme",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_acme" }],
    customKeys: null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: 2,
    providerConfig: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: new Date("2026-11-01T00:00:00Z"),
    ...overrides,
  };
}

describe("fingerprintCredential", () => {
  describe("given two rows storing the same key and one storing a rotated key", () => {
    /** @scenario "A stored key's fingerprint is the first 8 hex of sha256 over the stored key fields" */
    it("matches the same key, differs for the rotated one, and holds no key", () => {
      const first = fingerprintOf({ OPENAI_API_KEY: KEY });
      const second = fingerprintOf({ OPENAI_API_KEY: KEY });
      const rotated = fingerprintOf({ OPENAI_API_KEY: ROTATED });

      expect(first).toMatch(/^[0-9a-f]{8}$/);
      expect(first).toBe(
        createHash("sha256")
          .update(JSON.stringify([["OPENAI_API_KEY", KEY]]))
          .digest("hex")
          .slice(0, 8),
      );
      expect(second).toBe(first);
      expect(rotated).not.toBe(first);
      expect(KEY).not.toContain(first ?? "");
    });

    it("reads the fields in name order, so the stored order does not matter", () => {
      expect(fingerprintOf({ B: "2", A: "1" })).toBe(fingerprintOf({ A: "1", B: "2" }));
    });
  });

  describe("given no stored value", () => {
    it("is empty", () => {
      expect(fingerprintOf(null)).toBeNull();
      expect(fingerprintOf({ OPENAI_API_KEY: "" })).toBeNull();
    });
  });
});

describe("opsFactsOf", () => {
  describe("given a row whose stored key this process could not decrypt", () => {
    /** @scenario "A provider whose stored key cannot be read says a key is stored with no fingerprint" */
    it("says a key is stored with no fingerprint", () => {
      const facts = opsFactsOf({ row: row({ customKeys: null }), hasStoredKey: true });

      expect(facts).toEqual({
        id: "mp_1",
        provider: "openai",
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_acme" }],
        enabled: true,
        fallbackPriority: 2,
        createdAt: Date.parse("2026-10-01T00:00:00Z"),
        updatedAt: Date.parse("2026-11-01T00:00:00Z"),
        hasStoredKey: true,
        keyFingerprint: null,
      });
    });
  });

  describe("given a row with a readable key", () => {
    it("never carries the key", () => {
      const facts = opsFactsOf({
        row: row({ customKeys: { OPENAI_API_KEY: KEY } }),
        hasStoredKey: true,
      });

      expect(JSON.stringify(facts)).not.toContain(KEY);
      expect(facts.keyFingerprint).toBe(fingerprintOf({ OPENAI_API_KEY: KEY }));
    });
  });
});
