import type { OpsDoorAnswer, OpsDoorStatus, OpsExplainAnswer } from "@langwatch/ops-contract";

import { callerAddressBucket } from "./caller-address-bucket.rules.ts";

const DOOR_STATUSES: readonly OpsDoorStatus[] = [
  200, 201, 400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503,
];

/**
 * Rate-limit bucket for the caller: the address the door resolved, never a forwarding header.
 * An IPv6 caller counts by its /64; an unresolved caller shares the one unknown bucket.
 */
export function toCallerKey(callerAddress: string | null): string {
  return `ip:${callerAddress === null ? "unknown" : callerAddressBucket(callerAddress)}`;
}

/** A handled error's status as a door writes it; one outside the door's codes answers 500. */
export function toDoorStatus(httpStatus: number): OpsDoorStatus {
  return DOOR_STATUSES.find((status) => status === httpStatus) ?? 500;
}

/** One EXPLAIN answer, in the exact body the operator tool already parses. */
export function toExplainDoorAnswer(answer: OpsExplainAnswer): OpsDoorAnswer {
  switch (answer.status) {
    case "ok":
      return { status: 200, body: { type: answer.type, rows: answer.rows } };
    case "refused":
      return { status: 400, body: { message: answer.reason } };
    case "not_configured_in_production":
      return {
        status: 503,
        body: {
          message:
            "ClickHouse ops user is not configured on this instance (CLICKHOUSE_OPS_URL unset in production).",
        },
      };
    case "unavailable":
      return { status: 503, body: { message: "ClickHouse is not configured on this instance" } };
    case "failed":
      return { status: 502, body: { message: "ClickHouse refused the EXPLAIN" } };
  }
}
