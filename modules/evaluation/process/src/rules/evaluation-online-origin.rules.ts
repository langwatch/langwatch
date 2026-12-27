import type { EvaluationRunData } from "@langwatch/evaluation-contract";

/** Goose 00141's Origin, read as NULL while the tenant's target lacks it (NO-HOLDS). */
export const ORIGIN_LATE_COLUMN = { Origin: "CAST(NULL AS Nullable(String))" } as const;

/**
 * Only `online` and `backfill` count (ADR-245): `audit` and `evaluate` never do. A run without
 * an origin predates the column. Under a monitor id it is the online runtime's, unless it is a
 * guardrail: the legacy evaluate route also files a guardrail under the monitor id.
 */
export const ONLINE_ORIGINS =
  "(Origin IN ('online', 'backfill') OR (Origin IS NULL AND IsGuardrail = 0))";

/** The same rule over a run already read. */
export const isOnlineRun = (run: Pick<EvaluationRunData, "origin" | "isGuardrail">): boolean =>
  run.origin === "online" || run.origin === "backfill" || (run.origin == null && !run.isGuardrail);
