/**
 * The traces Test it lists before any judge runs: those of the picked range the query matches,
 * with the variables the judge would read. Read once the query parses; nothing is judged.
 */
import type { OnlineEvaluationTestWindow } from "@langwatch/evaluation-contract";
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";

import type { BatchSchedule } from "../model/online-evaluation-batch.ts";
import type { OwnInputs } from "../model/online-evaluation-own-inputs.ts";
import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationPreview({
  projectId,
  statement,
  level = "trace",
  schedule,
  ownInputs,
  window,
  limit,
  parses,
}: {
  projectId: string;
  statement: string;
  /** At conversation level each listed row is a conversation, by its latest trace. */
  level?: MonitorQueryLevel;
  /** At batch level, the schedule whose latest closed window is listed. */
  schedule?: BatchSchedule | undefined;
  /** What each trace is listed with when the query selects no variable (ADR-274). */
  ownInputs?: OwnInputs | undefined;
  /** The picked range; absent, the last 7 days, or at batch level the latest batch. */
  window?: OnlineEvaluationTestWindow | undefined;
  limit: number;
  /** Whether the query parses and the picked range can be read. */
  parses: boolean;
}) {
  const query = statement.trim();
  const mapped = ownInputs && {
    evaluatorType: ownInputs.evaluatorType,
    mappings: ownInputs.mappings,
    settings: ownInputs.settings,
  };
  return monitorApi.evaluations.previewOnlineEvaluationTest.useQuery(
    {
      projectId,
      level,
      query,
      ...(schedule ? { schedule } : {}),
      ...(mapped ? { mapped } : {}),
      ...(window ? { window } : {}),
      limit,
    },
    { enabled: parses && query.length > 0, retry: false },
  );
}
