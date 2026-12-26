import { monitorApi } from "./monitor-api.ts";

/**
 * An evaluator's versions, the latest one and the labels that point at one; empty for a new
 * evaluator.
 * `isRead` once the read answered, `isFailed` when it could not be read.
 */
export function useEvaluatorVersions({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string | undefined;
}) {
  const query = monitorApi.evaluators.listVersions.useQuery(
    { projectId, evaluatorId: evaluatorId ?? "" },
    { enabled: !!evaluatorId },
  );
  const versions = query.data?.versions ?? [];
  const latest = versions.reduce<number | null>(
    (max, row) => (max === null || row.version > max ? row.version : max),
    null,
  );
  const labels = (query.data?.labels ?? []).flatMap((row) =>
    row.version === null ? [] : [{ label: row.label, version: row.version }],
  );
  const isFailed = query.isError && !query.data;
  return { versions, latest, labels, isFailed, isRead: isFailed || !!query.data };
}
