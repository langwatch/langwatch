/**
 * The app and AI gateway internal channel's signature (gateway side: adapters/httpapi and
 * adapters/controlplane/signer.go). v1 is HMAC-SHA256 over method, path, unix seconds and the
 * body hash; v2 adds the raw query and a one-time nonce (ADR-224 decision 8).
 */
import { createHash, createHmac, randomBytes } from "node:crypto";

export const GATEWAY_SIGNATURE_HEADER = "X-LangWatch-Gateway-Signature";
export const GATEWAY_TIMESTAMP_HEADER = "X-LangWatch-Gateway-Timestamp";
export const GATEWAY_NONCE_HEADER = "X-LangWatch-Gateway-Nonce";
export const GATEWAY_SIGNATURE_V2_HEADER = "X-LangWatch-Gateway-Signature-V2";

/** hex(HMAC-SHA256) of one request at one timestamp, for a signer and a verifier alike. */
export function gatewayInternalSignature({
  secret,
  method,
  path,
  timestamp,
  body,
}: {
  secret: string;
  method: string;
  path: string;
  /** Unix seconds as written on the wire; a verifier passes the presented header verbatim. */
  timestamp: string;
  body: string;
}): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");

  return createHmac("sha256", secret)
    .update(`${method}\n${path}\n${timestamp}\n${bodyHash}`)
    .digest("hex");
}

/** The v2 signature: `v2`, method, path, raw query (no `?`), timestamp, nonce and body hash. */
export function gatewayInternalSignatureV2({
  secret,
  method,
  path,
  query,
  timestamp,
  nonce,
  body,
}: {
  secret: string;
  method: string;
  path: string;
  query: string;
  timestamp: string;
  nonce: string;
  body: string;
}): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");

  return createHmac("sha256", secret)
    .update(["v2", method, path, query, timestamp, nonce, bodyHash].join("\n"))
    .digest("hex");
}

/** The headers that sign one request, v1 and v2 together; a GET signs an empty body. */
export function gatewayInternalSignatureHeaders({
  secret,
  method,
  path,
  query = "",
  body = "",
  nowMs,
}: {
  secret: string;
  method: string;
  path: string;
  /** The raw query string as sent, without the leading `?`. */
  query?: string;
  body?: string;
  nowMs: number;
}): Record<string, string> {
  const timestamp = Math.floor(nowMs / 1_000).toString();
  const nonce = randomBytes(16).toString("hex");
  const signature = gatewayInternalSignature({ secret, method, path, timestamp, body });
  const signatureV2 = gatewayInternalSignatureV2({
    secret,
    method,
    path,
    query,
    timestamp,
    nonce,
    body,
  });

  return {
    [GATEWAY_SIGNATURE_HEADER]: signature,
    [GATEWAY_TIMESTAMP_HEADER]: timestamp,
    [GATEWAY_NONCE_HEADER]: nonce,
    [GATEWAY_SIGNATURE_V2_HEADER]: signatureV2,
  };
}
