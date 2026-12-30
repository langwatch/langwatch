/**
 * The sealed config answer the Go gateway's test opens (services/aigateway/adapters/controlplane/
 * testdata) still opens here, and this side's sealer still makes one that opens the same way, so
 * a change to the HKDF info, the salt or the AAD on one side fails a test (ADR-224 decision 7).
 */
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { GatewayInternalSealingService } from "../gateway-internal-sealing.service.ts";
import { openSealedAnswer } from "./support/sealed-answer.ts";

const fixtureSchema = z.object({
  private_key: z.string(),
  vk_id: z.string(),
  envelope: z.string(),
  plain: z.unknown(),
});

const fixture = fixtureSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../../services/aigateway/adapters/controlplane/testdata/sealed_config_answer.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

/** The raw X25519 public key for the fixture's raw private key, both base64. */
function publicKeyOf(privateKey: string): string {
  const pkcs8Prefix = Buffer.from("302e020100300506032b656e04220420", "hex");
  const key = createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, Buffer.from(privateKey, "base64")]),
    format: "der",
    type: "pkcs8",
  });
  const x = createPublicKey(key).export({ format: "jwk" }).x ?? "";

  return Buffer.from(x, "base64url").toString("base64");
}

const pair = { privateKey: fixture.private_key, publicKey: publicKeyOf(fixture.private_key) };

describe("the sealed config answer the gateway's test opens", () => {
  /** @scenario "a sealed answer from this control plane opens on the gateway" */
  it("opens here to the committed plain config for its virtual key", () => {
    expect(
      openSealedAnswer({ ...pair, envelope: fixture.envelope, boundTo: fixture.vk_id }).plaintext,
    ).toEqual(fixture.plain);
  });

  /** @scenario "a sealed answer from this control plane opens on the gateway" */
  it("is what this side's sealer still makes for the same key and answer", () => {
    const sealing = GatewayInternalSealingService.create({
      publicKey: pair.publicKey,
      strict: false,
    });
    const resealed = sealing.seal({ boundTo: fixture.vk_id, answer: fixture.plain }).sealed;

    expect(resealed.split(".").slice(0, 2)).toEqual(fixture.envelope.split(".").slice(0, 2));
    expect(openSealedAnswer({ ...pair, envelope: resealed, boundTo: fixture.vk_id })).toEqual({
      keyId: sealing.keyId,
      plaintext: fixture.plain,
    });
  });
});
