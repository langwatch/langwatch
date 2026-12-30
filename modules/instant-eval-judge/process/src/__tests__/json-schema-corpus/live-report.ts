/**
 * The table printed at the end of a live run: by fixture and backend, no answer text.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { LiveReport } from "./live-loop.ts";

export function formatLiveReport(report: LiveReport): string[] {
  const head = "fixture | backend | role | conforms | same verdict | cost USD";
  const lines = report.rows.map(
    (row) =>
      `${row.fixtureId} | ${row.backend} | ${row.role} | ${row.conforms} | ${row.sameVerdict} | ${row.costUsd.toFixed(6)}`,
  );
  const stop =
    report.outcome === "stopped"
      ? [`stopped before ${report.before.fixtureId} on ${report.before.backend}: the cap`]
      : [];
  return [head, ...lines, ...stop, `spent: ${report.spentUsd.toFixed(4)} USD`];
}
