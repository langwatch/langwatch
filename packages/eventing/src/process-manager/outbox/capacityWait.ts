import { isTenantBacklogFull } from "@langwatch/group-queue";

import {
  heldWriteIn,
  isOutOfStatementSlots,
  isServerOutOfMemory,
} from "../../services/errorHandling.ts";

/**
 * What refused a delivery for want of capacity, which clears as the load drains: a queue over its
 * tenant backlog bound (ADR-093), ClickHouse with no statement slot or memory, or a receiver's
 * rate limit. Also a store it must check first that does not answer, and a write held while its
 * organization moves to another ClickHouse server.
 */
export type CapacityRefusal =
  | "tenant_backlog"
  | "writes_held"
  | "statement_slots"
  | "server_memory"
  | "rate_limited"
  | "unread_check";

/**
 * Read by field, not instanceof: the error may have crossed a serialisation boundary. A wrapper
 * keeps the refusal in `cause` (a LangWatchQL budget refusal inside a DispatchError) unless the
 * wrapper itself refused a retry.
 */
function statedRefusalOf(error: unknown, depth = 0): CapacityRefusal | undefined {
  if (typeof error !== "object" || error === null || depth > 4) return undefined;
  if (Reflect.get(error, "rateLimited") === true || Reflect.get(error, "httpStatus") === 429) {
    return "rate_limited";
  }
  if (Reflect.get(error, "retryable") === false) return undefined;
  if (Reflect.get(error, "awaitsCheck") === true) return "unread_check";
  return statedRefusalOf(Reflect.get(error, "cause"), depth + 1);
}

/** What capacity refused the delivery, or undefined when the failure is about the delivery. */
export function capacityRefusalOf(error: unknown): CapacityRefusal | undefined {
  if (isTenantBacklogFull(error)) return "tenant_backlog";
  if (heldWriteIn(error) !== undefined) return "writes_held";
  if (isOutOfStatementSlots(error)) return "statement_slots";
  if (isServerOutOfMemory(error)) return "server_memory";
  return statedRefusalOf(error);
}

/** Whether the failure is a wait on capacity, which the outbox waits out without an attempt. */
export function isCapacityRefusal(error: unknown): boolean {
  return capacityRefusalOf(error) !== undefined;
}

/** The least wait before a refused message is offered again, by what refused it. */
const CAPACITY_WAIT_FLOOR_MS: Record<Exclude<CapacityRefusal, "tenant_backlog">, number> = {
  writes_held: 1_000,
  statement_slots: 2_000,
  server_memory: 30_000,
  rate_limited: 1_000,
  unread_check: 30_000,
};

/** The wait grows by an eighth of the time the message has waited, up to this. */
const CAPACITY_WAIT_CEILING_MS = 60_000;
const CAPACITY_WAIT_AGE_FRACTION = 1 / 8;

/**
 * How long a capacity-refused message waits: its floor, or an eighth of its age when longer
 * (at most a minute), stretched by up to as much again at random, so one burst's messages do
 * not come back together. A full tenant backlog keeps the outbox's own backoff (ADR-093).
 */
export function capacityWaitMs({
  refusal,
  ageMs,
  random,
}: {
  refusal: CapacityRefusal;
  ageMs: number;
  random: () => number;
}): number {
  if (refusal === "tenant_backlog") return 0;
  // A held write waits some seconds whatever its age: a longer wait would outlast the switch.
  const waitedMs = refusal === "writes_held" ? 0 : Math.max(0, ageMs);
  const grown = Math.min(waitedMs * CAPACITY_WAIT_AGE_FRACTION, CAPACITY_WAIT_CEILING_MS);
  const base = Math.max(CAPACITY_WAIT_FLOOR_MS[refusal], grown);
  return Math.floor(base * (1 + random()));
}
