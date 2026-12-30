/**
 * The gateway's half of a sealed answer, for tests only: the Go gateway opens it in
 * services/aigateway/adapters/controlplane/sealing.go. ADR-224 decision 7.
 */
import {
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from "node:crypto";

import type { VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import { Temporal } from "@langwatch/time";

import type { GatewayConfigPayload } from "../../../rules/gateway-config-wire.rules.ts";

const INFO = "langwatch-gateway-config-v1";

/** A fresh X25519 pair as the deployment carries it: raw 32 bytes, base64. */
export function testSealingKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const pub = publicKey.export({ format: "jwk" }).x ?? "";
  const priv = privateKey.export({ format: "jwk" }).d ?? "";

  return {
    publicKey: Buffer.from(pub, "base64url").toString("base64"),
    privateKey: Buffer.from(priv, "base64url").toString("base64"),
  };
}

/** Opens an `lwgs1` envelope with the private key, bound to `boundTo`; throws when it cannot. */
export function openSealedAnswer({
  privateKey,
  publicKey,
  envelope,
  boundTo,
}: {
  privateKey: string;
  publicKey: string;
  envelope: string;
  boundTo: string;
}): { keyId: string; plaintext: unknown } {
  const parts = envelope.split(".");
  const [version, keyId = "", eph = "", nonce = "", sealed = ""] = parts;
  if (version !== "lwgs1" || parts.length !== 5) throw new Error("not an lwgs1 envelope");
  const gatewayPublic = Buffer.from(publicKey, "base64");
  const ephPublic = Buffer.from(eph, "base64url");
  const shared = diffieHellman({
    privateKey: createPrivateKey({
      key: {
        kty: "OKP",
        crv: "X25519",
        d: Buffer.from(privateKey, "base64").toString("base64url"),
        x: gatewayPublic.toString("base64url"),
      },
      format: "jwk",
    }),
    publicKey: createPublicKey({
      key: { kty: "OKP", crv: "X25519", x: ephPublic.toString("base64url") },
      format: "jwk",
    }),
  });
  const key = Buffer.from(
    hkdfSync("sha256", shared, Buffer.concat([ephPublic, gatewayPublic]), INFO, 32),
  );
  const bytes = Buffer.from(sealed, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
  decipher.setAAD(Buffer.from(`lwgs1\n${keyId}\n${boundTo}`));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  const plain = Buffer.concat([
    decipher.update(bytes.subarray(0, bytes.length - 16)),
    decipher.final(),
  ]);

  return { keyId, plaintext: JSON.parse(plain.toString("utf8")) };
}

const AT = Temporal.Instant.from("2026-12-01T00:00:00.000Z");
/** The key a sealed config answer is for; only its id and revision matter to these tests. */
export const sealedKey: VirtualKeyWithScopes = {
  id: "vk-sealed",
  organizationId: "org-1",
  name: "sealed key",
  description: null,
  status: "ACTIVE",
  purpose: "USER",
  externalId: null,
  metadata: {},
  disabledAt: null,
  disabledReason: null,
  expiresAt: null,
  hashedSecret: "hashed",
  displayPrefix: "vk-lw-",
  principalUserId: null,
  traceProjectId: null,
  config: {},
  revision: 4n,
  previousHashedSecret: null,
  previousSecretValidUntil: null,
  revokedAt: null,
  revokedById: null,
  createdAt: AT,
  updatedAt: AT,
  createdById: "user-1",
  lastUsedAt: null,
  routingPolicyId: null,
  routingMode: "FALLBACK_ALL",
  scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
  principalUser: null,
  routingPolicy: null,
};

const NO_RULE = { deny: [], allow: null };

/** A complete config answer for `sealedKey`, with one provider credential to seal. */
export const sealedConfigPayload: GatewayConfigPayload = {
  revision: "4",
  vk_id: "vk-sealed",
  status: "active",
  display_prefix: "vk-lw-",
  organization_id: "org-1",
  project_id: "project-1",
  project_otlp_token: "lw-trace-token",
  team_id: null,
  principal_id: null,
  providers: [
    {
      id: "mp_1",
      slot: "primary",
      type: "openai",
      credentials: { api_key: "sk-test-provider" },
      config: {},
    },
  ],
  fallback: { chain: ["mp_1"], max_attempts: 1 },
  model_aliases: {},
  models_allowed: null,
  providers_allowed: null,
  routing_mode: "fallback_all",
  routing_excluded_providers: [],
  access_excluded_providers: [],
  routing_policy_name: null,
  cache: { mode: "respect", ttl_s: 0 },
  guardrails: [],
  guardrail_attachments: [],
  policy_rules: { tools: NO_RULE, mcp: NO_RULE, urls: NO_RULE, models: NO_RULE },
  rate_limits: { rpm: null, tpm: null, rpd: null },
  budgets: [],
  a2a_targets: [],
  cache_rules: [],
  langy_mirror_tier: "skip",
  trace_content: "content",
  metadata: {},
  vk_tags: [],
  expires_at: null,
};
