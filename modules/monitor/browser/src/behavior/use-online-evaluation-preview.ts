/**
 * The traces Test it lists before any judge runs: those of the last 7 days the query matches,
 * with the variables the judge would read. Read once the query parses; nothing is judged.
 */
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";

import type { BatchSchedule } from "../model/online-evaluation-batch.ts";
import { TEST_TRACE_LIMIT } from "../model/online-evaluation-test-gate.ts";
import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationPreview({
  projectId,
  statement,
  level = "trace",
  schedule,
  parses,
}: {
  projectId: string;
  statement: string;
  /** At conversation level each listed row is a conversation, by its latest trace. */
  level?: MonitorQueryLevel;
  /** At batch level, the schedule whose latest closed window is listed. */
  schedule?: BatchSchedule | undefined;
  parses: boolean;
}) {
  const query = statement.trim();
  return monitorApi.evaluations.previewOnlineEvaluationTest.useQuery(
    { projectId, level, query, ...(schedule ? { schedule } : {}), limit: TEST_TRACE_LIMIT },
    { enabled: parses && query.length > 0, retry: false },
  );
}
