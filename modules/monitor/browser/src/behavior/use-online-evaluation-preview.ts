/**
 * The traces Test it lists before any judge runs: those of the picked range the query matches,
 * with the variables the judge would read. Read once the query parses; nothing is judged.
 */
import type { OnlineEvaluationTestWindow } from "@langwatch/evaluation-contract";
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";
import type { BatchSchedule } from "@langwatch/monitor-contract/draft";

import type { OwnInputs } from "../model/online-evaluation-own-inputs.ts";
import type { CheckedCondition } from "../model/online-evaluation-preconditions.ts";
import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

const NO_CONDITIONS: readonly CheckedCondition[] = [];
/** How long typing in a condition pauses before the list is read again. */
const CONDITIONS_DEBOUNCE_MS = 500;

export function useOnlineEvaluationPreview({
  projectId,
  statement,
  level = "trace",
  schedule,
  ownInputs,
  preconditions = NO_CONDITIONS,
  window,
  limit,
  parses,
  keepsPrevious = false,
}: {
  projectId: string;
  statement: string;
  /** At conversation level each listed row is a conversation, by its latest trace. */
  level?: MonitorQueryLevel;
  /** At batch level, the schedule whose latest closed window is listed. */
  schedule?: BatchSchedule | undefined;
  /** What each trace is listed with when the query selects no variable (ADR-274). */
  ownInputs?: OwnInputs | undefined;
  /** The conditions under Only when a listed trace must also meet. */
  preconditions?: readonly CheckedCondition[] | undefined;
  /** The picked range; absent, the last 7 days, or at batch level the latest batch. */
  window?: OnlineEvaluationTestWindow | undefined;
  limit: number;
  /** Whether the query parses and the picked range can be read. */
  parses: boolean;
  /** Whether the last answer stands in for the next while it is read, so a list does not jump. */
  keepsPrevious?: boolean;
}) {
  const query = statement.trim();
  const written = JSON.stringify(preconditions);
  const settled = useDebouncedValue({ value: written, delayMs: CONDITIONS_DEBOUNCE_MS });
  // Removing the last condition, or leaving the level that reads them, waits for no typing.
  const checked = preconditions.length === 0 ? [] : (JSON.parse(settled) as CheckedCondition[]);
  const mapped = ownInputs && {
    evaluatorType: ownInputs.evaluatorType,
    mappings: ownInputs.mappings,
    settings: ownInputs.settings,
    ...(ownInputs.movedEvaluatorId ? { evaluatorId: ownInputs.movedEvaluatorId } : {}),
  };
  return monitorApi.evaluations.previewOnlineEvaluationTest.useQuery(
    {
      projectId,
      level,
      query,
      ...(schedule ? { schedule } : {}),
      ...(mapped ? { mapped } : {}),
      ...(checked.length > 0 ? { preconditions: checked } : {}),
      ...(window ? { window } : {}),
      limit,
    },
    {
      enabled: parses && query.length > 0,
      retry: false,
      ...(keepsPrevious ? { placeholderData: (previous) => previous } : {}),
    },
  );
}
