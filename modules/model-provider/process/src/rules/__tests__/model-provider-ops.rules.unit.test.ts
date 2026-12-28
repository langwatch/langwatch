/** @see modules/staff-access/specs/staff-access-functions-providers.feature */
import { createHash } from "node:crypto";

import type { ModelProvider } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  fingerprintCredential,
  opsFactsOf,
  opsFingerprintKeyOf,
} from "../model-provider-ops.rules.ts";

const KEY = "fake-key-one";
const ROTATED = "fake-key-two";
const FINGERPRINT_KEY = opsFingerprintKeyOf("test-key-pepper");

/** The fingerprint text, or null when no secret field holds a value. */
function fingerprintOf(
  customKeys: Record<string, unknown> | null,
  organizationId = "org_acme",
): string | null {
  const credential = fingerprintCredential({
    customKeys,
    organizationId,
    fingerprintKey: FINGERPRINT_KEY,
  });
  return credential.kind === "fingerprint" ? credential.fingerprint : null;
}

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
    /** @scenario "A stored key's fingerprint is a keyed hash of the secret key fields, per organization" */
    it("matches the same key, differs for the rotated one, and holds no key", () => {
      const first = fingerprintOf({ OPENAI_API_KEY: KEY });
      const second = fingerprintOf({ OPENAI_API_KEY: KEY });
      const rotated = fingerprintOf({ OPENAI_API_KEY: ROTATED });

      expect(first).toMatch(/^[0-9a-f]{8}$/);
      expect(second).toBe(first);
      expect(rotated).not.toBe(first);
      expect(KEY).not.toContain(first ?? "");
    });

    /** @scenario "A stored key's fingerprint is a keyed hash of the secret key fields, per organization" */
    it("reads different for the same key in another organization", () => {
      expect(fingerprintOf({ OPENAI_API_KEY: KEY }, "org_globex")).not.toBe(
        fingerprintOf({ OPENAI_API_KEY: KEY }, "org_acme"),
      );
    });

    /** @scenario "A stored key's fingerprint is a keyed hash of the secret key fields, per organization" */
    it("cannot be matched by a plain sha256 of a guessed key", () => {
      const fingerprint = fingerprintOf({ OPENAI_API_KEY: KEY });
      const unkeyed = createHash("sha256")
        .update(JSON.stringify(["org_acme", [["OPENAI_API_KEY", KEY]]]))
        .digest("hex")
        .slice(0, 8);

      expect(fingerprint).not.toBe(unkeyed);
    });

    /** @scenario "A stored key's fingerprint is a keyed hash of the secret key fields, per organization" */
    it("keeps its fingerprint when only a non-secret field changes", () => {
      expect(
        fingerprintOf({ OPENAI_API_KEY: KEY, OPENAI_BASE_URL: "https://one.example.com/v1" }),
      ).toBe(fingerprintOf({ OPENAI_API_KEY: KEY, OPENAI_BASE_URL: "https://two.example.com/v1" }));
    });
  });

  describe("given no secret field holds a value", () => {
    it("has no fingerprint", () => {
      expect(fingerprintOf(null)).toBeNull();
      expect(fingerprintOf({ OPENAI_API_KEY: "" })).toBeNull();
      expect(fingerprintOf({ OPENAI_BASE_URL: "https://proxy.example.com/v1" })).toBeNull();
    });
  });
});

describe("opsFactsOf", () => {
  describe("given a row with a readable key", () => {
    it("answers its settings, scopes and fingerprint, never the key or the row name", () => {
      const facts = opsFactsOf({
        row: row({ customKeys: { OPENAI_API_KEY: KEY } }),
        keyState: "read",
        fingerprintKey: FINGERPRINT_KEY,
      });

      expect(facts).toMatchObject({
        id: "mp_1",
        provider: "openai",
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_acme" }],
        enabled: true,
        fallbackPriority: 2,
        hasStoredKey: true,
        keyFingerprint: fingerprintOf({ OPENAI_API_KEY: KEY }),
      });
      expect(JSON.stringify(facts)).not.toContain(KEY);
      expect(JSON.stringify(facts)).not.toContain("OpenAI");
    });
  });

  describe("given a deployment with no key pepper", () => {
    it("says a key is stored and leaves the fingerprint out", () => {
      const facts = opsFactsOf({
        row: row({ customKeys: { OPENAI_API_KEY: KEY } }),
        keyState: "read",
        fingerprintKey: void 0,
      });

      expect(facts).toMatchObject({ hasStoredKey: true, keyFingerprint: null });
    });
  });
});
