/**
 * The traces Test it lists before any judge runs: those of the last 7 days the query matches,
 * with the variables the judge would read. Read once the query parses; nothing is judged.
 */
import { TEST_TRACE_LIMIT } from "../model/online-evaluation-test-gate.ts";
import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationPreview({
  projectId,
  statement,
  parses,
}: {
  projectId: string;
  statement: string;
  parses: boolean;
}) {
  const query = statement.trim();
  return monitorApi.evaluations.previewOnlineEvaluationTest.useQuery(
    { projectId, query, limit: TEST_TRACE_LIMIT },
    { enabled: parses && query.length > 0, staleTime: 60_000, retry: false },
  );
}
