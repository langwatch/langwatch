/** The online evaluations list's seven-day summaries, read while the editor is on (ADR-245). */

import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { toEpochMs } from "@langwatch/time";

import type { OnlineEvaluationSummaryRow } from "../model/online-evaluation-results-words.ts";
import { piiStatusOf } from "../model/pii-price-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { useModelNotices } from "./use-model-notices.ts";
import { usePiiChecksNothing, usePiiStatusTerms } from "./use-pii-check-terms.ts";

/** The monitor fields a row reads, as the list query hands them over the wire. */
type ListedMonitor = Pick<
  MonitorWithEvaluator,
  | "id"
  | "name"
  | "checkType"
  | "level"
  | "query"
  | "enabled"
  | "autoPausedReason"
  | "autoPausedCause"
  | "executionMode"
  | "createdBy"
  | "parameters"
> & {
  evaluator: (OnlineEvaluationSummaryRow["evaluator"] & { createdAt?: string }) | null;
  /** ISO, as the list query hands it over the wire. */
  createdAt?: string;
  evaluatorSince?: string | null | undefined;
};

/** Every evaluation's row with its last seven days; nothing is read while `enabled` is false. */
export function useOnlineEvaluationSummaries({
  projectId,
  timeZone,
  enabled,
  monitors,
}: {
  projectId: string | undefined;
  timeZone: string;
  enabled: boolean;
  monitors: readonly ListedMonitor[] | undefined;
}) {
  const shown = { projectId, monitors: enabled ? monitors : undefined };
  const terms = usePiiStatusTerms(shown);
  const checksNothing = usePiiChecksNothing(shown);
  const summaries = monitorApi.evaluations.listOnlineEvaluationSummaries.useQuery(
    { projectId: projectId ?? "", timeZone },
    { enabled: !!projectId && enabled },
  );
  const modelNotices = useModelNotices({ projectId, monitors: enabled ? monitors : [] });
  const byMonitor = new Map(
    (summaries.data?.evaluations ?? []).map((summary) => [summary.monitorId, summary] as const),
  );
  const rows: OnlineEvaluationSummaryRow[] = (monitors ?? []).map((monitor) => ({
    id: monitor.id,
    name: monitor.name,
    checkType: monitor.checkType,
    level: monitor.level,
    query: monitor.query,
    enabled: monitor.enabled,
    autoPausedReason: monitor.enabled ? null : (monitor.autoPausedReason ?? null),
    autoPausedCause: monitor.enabled ? null : (monitor.autoPausedCause ?? null),
    executionMode: monitor.executionMode,
    piiStatus: piiStatusOf({ ...monitor, terms }),
    checksNothing: checksNothing(monitor),
    createdByName: monitor.createdBy?.name ?? null,
    createdAt: monitor.createdAt ? toEpochMs(monitor.createdAt) : null,
    evaluator: monitor.evaluator,
    modelNotice: modelNotices.get(monitor.id),
    summary: byMonitor.get(monitor.id),
  }));
  return { summaries, rows };
}
