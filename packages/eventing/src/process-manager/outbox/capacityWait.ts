import { isTenantBacklogFull } from "@langwatch/group-queue";

import { isOutOfStatementSlots, isServerOutOfMemory } from "../../services/errorHandling.ts";

/**
 * What refused a delivery for want of capacity rather than for anything wrong with it:
 * a queue over its tenant backlog bound (ADR-093), ClickHouse with no statement slot or
 * out of memory, or a receiver's rate limit. Such a refusal clears as the load drains.
 */
export type CapacityRefusal =
  | "tenant_backlog"
  | "statement_slots"
  | "server_memory"
  | "rate_limited";

/** Read by field, not instanceof: the error may have crossed a serialisation boundary. */
function isRateLimited(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return Reflect.get(error, "rateLimited") === true || Reflect.get(error, "httpStatus") === 429;
}

export function capacityRefusalOf(error: unknown): CapacityRefusal | undefined {
  if (isTenantBacklogFull(error)) return "tenant_backlog";
  if (isOutOfStatementSlots(error)) return "statement_slots";
  if (isServerOutOfMemory(error)) return "server_memory";
  if (isRateLimited(error)) return "rate_limited";
  return undefined;
}

export function isCapacityRefusal(error: unknown): boolean {
  return capacityRefusalOf(error) !== undefined;
}

/** The least wait before a refused message is offered again, by what refused it. */
const CAPACITY_WAIT_FLOOR_MS: Record<Exclude<CapacityRefusal, "tenant_backlog">, number> = {
  statement_slots: 2_000,
  server_memory: 30_000,
  rate_limited: 1_000,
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
  const grown = Math.min(Math.max(0, ageMs) * CAPACITY_WAIT_AGE_FRACTION, CAPACITY_WAIT_CEILING_MS);
  const base = Math.max(CAPACITY_WAIT_FLOOR_MS[refusal], grown);
  return Math.floor(base * (1 + random()));
}
