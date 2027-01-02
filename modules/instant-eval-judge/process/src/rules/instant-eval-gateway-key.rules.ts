/**
 * What the judge makes of the gateway's virtual key (ADR-190 decision 15): found, not revoked and
 * tracing structure only, else the gateway would trace customers' text. `unreadable` is an outage
 * of the lookup, told apart from a key that must be fixed.
 */

import { parseVirtualKeyConfig } from "@langwatch/gateway-contract";
import type { InstantEvalGatewayProblem } from "@langwatch/instant-eval-judge-contract";

/** How long a read of the key is trusted before it is read again. */
export const INSTANT_EVAL_GATEWAY_KEY_RECHECK_MS = 60_000;

/**
 * How long one read of the key may take before it counts as unreadable, so a hung read never
 * holds up start.
 */
export const INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS = 5_000;

/** Whose calls a gateway key sends: every judge call's, or the search bar's alone. */
export type InstantEvalGatewayKeyUse = "checks" | "smart_search";

const KEY_NAMES: Readonly<Record<InstantEvalGatewayKeyUse, string>> = {
  checks: "Instant Evals gateway key",
  smart_search: "Smart search gateway key",
};

export type InstantEvalGatewayKeyState = "structural" | "not_structural" | "unreadable";

/** What the gateway holds for the key, as `GatewayApi.findVirtualKeyBySecret` answers it. */
export type InstantEvalGatewayKeyRecord = { config: unknown; revokedAt: unknown } | null;

/** The one error event to log for a key the legs cannot use: never the key, only what it needs. */
export interface InstantEvalGatewayKeyEvent {
  readonly level: "error";
  readonly message: string;
  readonly fields: Readonly<{
    problem: Extract<InstantEvalGatewayProblem, "key_not_structural" | "key_unreadable">;
    errorClass?: string;
    errorMessage?: string | undefined;
  }>;
}

export interface InstantEvalGatewayKeyVerdict {
  readonly state: InstantEvalGatewayKeyState;
  /** Absent when the key is fine. */
  readonly event?: InstantEvalGatewayKeyEvent;
}

const SKIP_NOTE = "its legs skip";

/** What the gateway answered for the key, or the error its lookup threw. */
export function instantEvalGatewayKeyVerdictOf(
  reading: { record: InstantEvalGatewayKeyRecord } | { error: unknown },
  keyUse: InstantEvalGatewayKeyUse = "checks",
): InstantEvalGatewayKeyVerdict {
  const keyName = KEY_NAMES[keyUse];
  if ("error" in reading) {
    const { error } = reading;
    return {
      state: "unreadable",
      event: {
        level: "error",
        message: `${keyName} could not be read (an outage, not a bad key); ${SKIP_NOTE} until it can be`,
        fields: {
          problem: "key_unreadable",
          errorClass: error instanceof Error ? error.constructor.name : typeof error,
          errorMessage: error instanceof Error ? error.message : void 0,
        },
      },
    };
  }
  const { record } = reading;
  if (!record) {
    return notStructural(`${keyName} was not found by the gateway; ${SKIP_NOTE}`);
  }
  if (record.revokedAt) {
    return notStructural(`${keyName} is revoked; ${SKIP_NOTE}`);
  }
  if (parseVirtualKeyConfig(record.config).traceContent !== "structural") {
    return notStructural(
      `${keyName} is not traceContent structural, so the gateway would trace customers' text; ${SKIP_NOTE}`,
    );
  }
  return { state: "structural" };
}

/**
 * What an operator reads when the gateway refuses one of LangWatch's own keys. A spent search
 * budget is the limit doing its work, so it is a warning and never reads as the checks' outage.
 */
export function instantEvalGatewayKeyRefusalOf({
  isBudgetExceeded,
  keyUse,
}: {
  isBudgetExceeded: boolean;
  keyUse: InstantEvalGatewayKeyUse;
}): { level: "warn" | "error"; message: string } {
  const keyName = KEY_NAMES[keyUse];
  if (!isBudgetExceeded) {
    return {
      level: "error",
      message: `${keyName} was refused by the gateway; every gateway leg skips until it is fixed`,
    };
  }
  return keyUse === "smart_search"
    ? {
        level: "warn",
        message: `${keyName} reached its own limit; searches are routed without it until it resets`,
      }
    : {
        level: "error",
        message: `${keyName} reached LangWatch's own budget; every hosted model call fails until it is raised`,
      };
}

function notStructural(message: string): InstantEvalGatewayKeyVerdict {
  return {
    state: "not_structural",
    event: { level: "error", message, fields: { problem: "key_not_structural" } },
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
