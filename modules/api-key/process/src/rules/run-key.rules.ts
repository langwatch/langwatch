import {
  RUN_KEY_LIFETIME_MS,
  type ApiKey,
  type ScenarioRunKeyBinding,
} from "@langwatch/api-key-contract";

/** A held run key is handed out only while at least this much of its life remains. */
export const RUN_KEY_REUSE_MARGIN_MS = 5 * 60 * 1000;

/** The life a handed-out key must still have: the caller's bound, never under the margin. */
function runKeyFloorMs(minRemainingMs: number | undefined): number {
  return Math.max(RUN_KEY_REUSE_MARGIN_MS, minRemainingMs ?? 0);
}

/** A fresh key outlives the caller's bound by the reuse window, so it can still be shared. */
export function runKeyLifetimeMs(minRemainingMs: number | undefined): number {
  return Math.max(RUN_KEY_LIFETIME_MS, runKeyFloorMs(minRemainingMs) + RUN_KEY_REUSE_MARGIN_MS);
}

/** A held key serves another run only while it still covers that run's floor. */
export function isRunKeyReusable({
  expiresAtMs,
  nowMs,
  minRemainingMs,
}: {
  expiresAtMs: number;
  nowMs: number;
  minRemainingMs: number | undefined;
}): boolean {
  return expiresAtMs - nowMs >= runKeyFloorMs(minRemainingMs);
}

/** The needed permissions the starter does not hold, in the order they are listed. */
export function missingRunPermissions({
  needed,
  held,
}: {
  needed: readonly string[];
  held: readonly string[];
}): readonly string[] {
  const holds = new Set(held);

  return needed.filter((permission) => !holds.has(permission));
}

/**
 * One key per starter, starting key, project and permission set: a narrower run never borrows.
 * A scenario run's key is its own (ADR-228), so no other run's key reads what it may.
 */
export function runKeyCacheKey({
  userId,
  callerApiKeyId,
  projectId,
  permissions,
  scenarioRun,
}: {
  userId: string | null;
  callerApiKeyId?: string | null | undefined;
  projectId: string;
  permissions: readonly string[];
  scenarioRun?: { runId: string } | undefined;
}): string {
  const shared = [userId, callerApiKeyId ?? null, projectId, [...permissions].toSorted()];
  return JSON.stringify(scenarioRun ? [...shared, scenarioRun.runId] : shared);
}

/** What a key's row says of a scenario run (ADR-228): bound to one, or to none. */
export type ScenarioRunKeyRead =
  | { kind: "bound"; binding: ScenarioRunKeyBinding }
  | { kind: "unbound" };

/** The run a key's row binds it to: only a key LangWatch minted for itself carries one. */
export function scenarioRunBindingOf({
  row,
}: {
  row: Pick<ApiKey, "isSystemManaged" | "scenarioRunId" | "scenarioRunTargetType"> | null;
}): ScenarioRunKeyRead {
  if (!row?.isSystemManaged || !row.scenarioRunId || !row.scenarioRunTargetType) {
    return { kind: "unbound" };
  }
  return {
    kind: "bound",
    binding: { runId: row.scenarioRunId, targetType: row.scenarioRunTargetType },
  };
}

/** The run a resolved credential names, which trace ingest marks the key's spans with. */
export function scenarioRunIdOf({
  row,
}: {
  row: Pick<ApiKey, "isSystemManaged" | "scenarioRunId" | "scenarioRunTargetType"> | null;
}): { scenarioRunId: string } | Record<string, never> {
  const read = scenarioRunBindingOf({ row });
  return read.kind === "bound" ? { scenarioRunId: read.binding.runId } : {};
}
