import { createHash, createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  GATEWAY_NONCE_HEADER,
  GATEWAY_SIGNATURE_HEADER,
  GATEWAY_SIGNATURE_V2_HEADER,
  GATEWAY_TIMESTAMP_HEADER,
  gatewayInternalSignature,
  gatewayInternalSignatureHeaders,
  gatewayInternalSignatureV2,
} from "../gateway-internal-signature.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("gatewayInternalSignatureHeaders", () => {
  it("signs method, path, unix seconds and the body hash, each on its own line", () => {
    const headers = gatewayInternalSignatureHeaders({
      secret: "s3cr3t",
      method: "POST",
      path: "/internal/transform",
      body: '{"ok":true}',
      nowMs: 1_700_000_000_999,
    });

    expect(headers[GATEWAY_TIMESTAMP_HEADER]).toBe("1700000000");
    expect(headers[GATEWAY_SIGNATURE_HEADER]).toBe(
      createHmac("sha256", "s3cr3t")
        .update(`POST\n/internal/transform\n1700000000\n${sha256('{"ok":true}')}`)
        .digest("hex"),
    );
  });

  it("signs a GET over an empty body", () => {
    const headers = gatewayInternalSignatureHeaders({
      secret: "s3cr3t",
      method: "GET",
      path: "/internal/control-plane",
      nowMs: 1_700_000_000_000,
    });

    expect(headers[GATEWAY_SIGNATURE_HEADER]).toBe(
      createHmac("sha256", "s3cr3t")
        .update(`GET\n/internal/control-plane\n1700000000\n${sha256("")}`)
        .digest("hex"),
    );
  });

  it("gives a verifier the signature the headers carry, at the presented timestamp", () => {
    const headers = gatewayInternalSignatureHeaders({
      secret: "s3cr3t",
      method: "POST",
      path: "/api/internal/gateway/spend-commands",
      body: "{}",
      nowMs: 1_700_000_000_000,
    });

    expect(
      gatewayInternalSignature({
        secret: "s3cr3t",
        method: "POST",
        path: "/api/internal/gateway/spend-commands",
        timestamp: headers[GATEWAY_TIMESTAMP_HEADER] ?? "",
        body: "{}",
      }),
    ).toBe(headers[GATEWAY_SIGNATURE_HEADER]);
  });
});

/** The same vector is checked by services/aigateway/adapters/controlplane/signer_test.go. */
const VECTOR = {
  secret: "vector-secret-0123456789abcdef0123456789", // gitleaks:allow (published test vector)
  method: "POST",
  path: "/api/internal/gateway/codex/refresh",
  query: "organization_id=org-1&since=0",
  timestamp: "1765000000",
  nonce: "00112233445566778899aabbccddeeff",
  body: '{"provider_row_id":"mp_1"}',
  signature: "09796b17d33ff503690ee984f479afdf986fe266c957e44edd9c5248b21a9173",
} as const;

describe("gatewayInternalSignatureV2", () => {
  it("matches the shared vector over method, path, raw query, timestamp, nonce and body hash", () => {
    const { signature, ...signed } = VECTOR;

    expect(gatewayInternalSignatureV2(signed)).toBe(signature);
  });

  it("changes when only the query changes", () => {
    const { signature: _signature, ...signed } = VECTOR;

    const original = gatewayInternalSignatureV2(signed);
    const changed = gatewayInternalSignatureV2({
      ...signed,
      query: "organization_id=org-2&since=0",
    });

    expect(changed).toMatch(/^[0-9a-f]{64}$/);
    expect(changed).not.toBe(original);
  });
});

describe("gatewayInternalSignatureHeaders with a query", () => {
  /** @scenario "the shared signer sends the v1 and v2 signatures together" */
  it("sends the v1 signature, a fresh nonce and a v2 signature over the query", () => {
    const sign = () =>
      gatewayInternalSignatureHeaders({
        secret: VECTOR.secret,
        method: "GET",
        path: "/api/internal/gateway/changes",
        query: "organization_id=org-1&since=0",
        nowMs: 1_765_000_000_000,
      });
    const first = sign();
    const second = sign();

    expect(first[GATEWAY_SIGNATURE_HEADER]).toBe(
      createHmac("sha256", VECTOR.secret)
        .update(`GET\n/api/internal/gateway/changes\n1765000000\n${sha256("")}`)
        .digest("hex"),
    );
    expect(first[GATEWAY_NONCE_HEADER]).toMatch(/^[0-9a-f]{32}$/);
    expect(second[GATEWAY_NONCE_HEADER]).not.toBe(first[GATEWAY_NONCE_HEADER]);
    expect(first[GATEWAY_SIGNATURE_V2_HEADER]).toBe(
      gatewayInternalSignatureV2({
        secret: VECTOR.secret,
        method: "GET",
        path: "/api/internal/gateway/changes",
        query: "organization_id=org-1&since=0",
        timestamp: "1765000000",
        nonce: first[GATEWAY_NONCE_HEADER] ?? "",
        body: "",
      }),
    );
  });
});
