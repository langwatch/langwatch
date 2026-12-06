/**
 * The `lwgs1` envelope (ADR-224 decision 7): an ephemeral X25519 agreement with the gateway's
 * public key, HKDF-SHA256 and AES-256-GCM, bound to the key id and the record it answers.
 * The gateway opens it in services/aigateway/adapters/controlplane/sealing.go.
 */
import {
  createCipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";

const VERSION = "lwgs1";
const INFO = "langwatch-gateway-config-v1";
const X25519_KEY_BYTES = 32;

/** A gateway public key from its base64 form; `null` unless 32 bytes that complete an agreement. */
export function parseSealingPublicKey(base64: string): { raw: Buffer; key: KeyObject } | null {
  const raw = Buffer.from(base64.trim(), "base64");
  if (raw.length !== X25519_KEY_BYTES || raw.toString("base64") !== base64.trim()) return null;
  const key = createPublicKey({
    key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") },
    format: "jwk",
  });
  try {
    diffieHellman({ privateKey: generateKeyPairSync("x25519").privateKey, publicKey: key });
  } catch {
    return null;
  }

  return { raw, key };
}

/** The key's id: the first 8 bytes of sha256(public key), hex. Derived, never configured. */
export function sealingKeyId(raw: Buffer): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

/** Seals `plaintext` to the gateway key, bound to `boundTo` (a virtual key or provider row id). */
export function sealToGateway({
  publicKey,
  keyId,
  boundTo,
  plaintext,
}: {
  publicKey: { raw: Buffer; key: KeyObject };
  keyId: string;
  boundTo: string;
  plaintext: string;
}): string {
  const ephemeral = generateKeyPairSync("x25519");
  const ephemeralRaw = Buffer.from(
    ephemeral.publicKey.export({ format: "jwk" }).x ?? "",
    "base64url",
  );
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: publicKey.key });
  const key = Buffer.from(
    hkdfSync("sha256", shared, Buffer.concat([ephemeralRaw, publicKey.raw]), INFO, 32),
  );
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`${VERSION}\n${keyId}\n${boundTo}`));
  const sealed = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  return [VERSION, keyId, ephemeralRaw, nonce, sealed]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Whether the gateway's `X-LangWatch-Gateway-Sealing-Keys` header lists `keyId`. */
export function offersSealingKey({
  offer,
  keyId,
}: {
  offer: string | undefined;
  keyId: string;
}): boolean {
  if (!offer) return false;

  return offer.split(",").some((offered) => offered.trim() === keyId);
}
