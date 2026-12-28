/**
 * Whether an empty conversation list is empty because no trace carries a conversation id: the last
 * 90 days hold traces, and neither they nor the range picked hold a conversation. Reads nothing
 * until the list came back empty. A preview refuses a statement with no variable, hence `id`.
 */
import { LONGEST_WINDOW } from "../model/online-evaluation-test-range.ts";
import { useOnlineEvaluationPreview } from "./use-online-evaluation-preview.ts";
import type { useTestReads } from "./use-test-reads.ts";

const CONVERSATIONS = {
  statement: "SELECT TraceId, ConversationId, TraceId AS id FROM conversations",
  level: "conversation",
  limit: 1,
} as const;

export function useMissingConversationIds({
  projectId,
  picks: { range, reads },
  isListEmpty,
}: {
  projectId: string;
  picks: Pick<ReturnType<typeof useTestReads>, "range" | "reads">;
  /** Whether the evaluation reads conversations and its list came back with none. */
  isListEmpty: boolean;
}): boolean {
  // Two picked dates may lie before the last 90 days, which every other range is within.
  const pickedDates = range.kind === "custom" ? reads.window : undefined;
  const recent = useOnlineEvaluationPreview({
    ...CONVERSATIONS,
    projectId,
    window: LONGEST_WINDOW,
    parses: isListEmpty,
  });
  const hasNoRecent = isListEmpty && recent.data?.traces.length === 0;
  const picked = useOnlineEvaluationPreview({
    ...CONVERSATIONS,
    projectId,
    window: pickedDates,
    parses: hasNoRecent && pickedDates !== undefined,
  });
  const hasNoConversation =
    hasNoRecent && (pickedDates === undefined || picked.data?.traces.length === 0);
  const traces = useOnlineEvaluationPreview({
    projectId,
    statement: "SELECT TraceId, TraceId AS id FROM traces",
    window: LONGEST_WINDOW,
    limit: 1,
    parses: hasNoConversation,
  });
  return hasNoConversation && (traces.data?.traces.length ?? 0) > 0;
}
