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
