/**
 * What a monitor that paused itself says about why.
 * Spec: modules/monitor/specs/monitor-auto-pause.feature
 */
import type { Monitor } from "@langwatch/monitor-contract";

/** The whole percentage of runs that errored, rounded down so 89.9% never reads as 90%. */
function failureRatePercent({ runs, errors }: { runs: number; errors: number }): number {
  return Math.floor((errors / runs) * 100);
}

/** The reason stored on the monitor and shown beside it. */
export function monitorAutoPauseReason({
  runs,
  errors,
  topError,
}: {
  runs: number;
  errors: number;
  topError: string | null;
}): string {
  const rate = `${failureRatePercent({ runs, errors })}% of evaluations failed in the last hour (${errors} of ${runs})`;
  return topError ? `${rate}. Most common error: ${topError}` : rate;
}

/** What a refused query reads, in a member's words: "trace input and output". */
export function withheldWordsOf(gates: readonly string[]): string {
  const [input, output] = [gates.includes("input"), gates.includes("output")];
  if (input && output) return "trace input and output";
  if (input) return "trace input";
  return output ? "trace output" : "data";
}

/** The reason stored for a monitor whose query the privacy settings refuse. */
export function monitorQueryRefusedReason(gates: readonly string[]): string {
  return `This online evaluation reads ${withheldWordsOf(gates)}, which your privacy settings hide from online evaluations.`;
}

/**
 * Saving the settings of a monitor that paused itself is the fix, so it runs again.
 * A write that names `enabled` decides on its own.
 */
export function resumesOnSave({
  existing,
  write,
}: {
  existing: Pick<Monitor, "enabled" | "autoPausedAt"> | undefined;
  write: { enabled?: boolean };
}): boolean {
  return (
    write.enabled === undefined &&
    existing !== undefined &&
    !existing.enabled &&
    Boolean(existing.autoPausedAt)
  );
}
