/**
 * What the judge makes of the gateway's virtual key (ADR-190 decision 15): found, not revoked and
 * tracing structure only, else the gateway would trace customers' text. `unreadable` is an outage
 * of the lookup, told apart from a key that must be fixed.
 */

import { parseVirtualKeyConfig } from "@langwatch/gateway-contract";

/** How long a read of the key is trusted before it is read again. */
export const INSTANT_EVAL_GATEWAY_KEY_RECHECK_MS = 60_000;

export type InstantEvalGatewayKeyState = "structural" | "not_structural" | "unreadable";

/** What the gateway holds for the key, as `GatewayApi.findVirtualKeyBySecret` answers it. */
export type InstantEvalGatewayKeyRecord = { config: unknown; revokedAt: unknown } | null;

export function instantEvalGatewayKeyStateOf(
  record: InstantEvalGatewayKeyRecord,
): InstantEvalGatewayKeyState {
  if (!record || record.revokedAt) return "not_structural";
  const isStructural = parseVirtualKeyConfig(record.config).traceContent === "structural";
  return isStructural ? "structural" : "not_structural";
}

/** The error's class and message, never the key: what an operator needs to tell an outage. */
export function instantEvalGatewayKeyFailureOf(error: unknown): {
  errorClass: string;
  errorMessage: string | undefined;
} {
  return {
    errorClass: error instanceof Error ? error.constructor.name : typeof error,
    errorMessage: error instanceof Error ? error.message : void 0,
  };
}

export function isInstantEvalGatewayKeyFresh({
  checkedAt,
  now,
}: {
  checkedAt: number;
  now: number;
}): boolean {
  return now - checkedAt < INSTANT_EVAL_GATEWAY_KEY_RECHECK_MS;
}
