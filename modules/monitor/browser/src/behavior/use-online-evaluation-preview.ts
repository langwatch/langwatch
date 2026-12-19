/**
 * The traces Test it lists before any judge runs: those of the last 7 days the query matches,
 * with the variables the judge would read. Read once the query parses; nothing is judged.
 */
import { TEST_TRACE_LIMIT } from "../model/online-evaluation-test-gate.ts";
import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationPreview({
  projectId,
  statement,
  level = "trace",
  parses,
}: {
  projectId: string;
  statement: string;
  /** At conversation level each listed row is a conversation, by its latest trace. */
  level?: "trace" | "conversation";
  parses: boolean;
}) {
  const query = statement.trim();
  return monitorApi.evaluations.previewOnlineEvaluationTest.useQuery(
    { projectId, level, query, limit: TEST_TRACE_LIMIT },
    { enabled: parses && query.length > 0, retry: false },
  );
}
