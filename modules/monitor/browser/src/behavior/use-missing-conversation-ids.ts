/**
 * Whether an empty conversation list is empty because no trace carries a conversation id: the
 * same range holds traces and not one conversation. Reads nothing until the list came back empty.
 * A preview refuses a statement with no variable, hence `id`.
 */
import type { OnlineEvaluationTestWindow } from "@langwatch/evaluation-contract";

import { useOnlineEvaluationPreview } from "./use-online-evaluation-preview.ts";

export function useMissingConversationIds({
  projectId,
  window,
  isListEmpty,
}: {
  projectId: string;
  window?: OnlineEvaluationTestWindow | undefined;
  /** Whether the evaluation reads conversations and its list came back with none. */
  isListEmpty: boolean;
}): boolean {
  const range = window ? { window } : {};
  const conversations = useOnlineEvaluationPreview({
    projectId,
    statement: "SELECT TraceId, ConversationId, TraceId AS id FROM conversations",
    level: "conversation",
    ...range,
    limit: 1,
    parses: isListEmpty,
  });
  const hasNoConversation = isListEmpty && conversations.data?.traces.length === 0;
  const traces = useOnlineEvaluationPreview({
    projectId,
    statement: "SELECT TraceId, TraceId AS id FROM traces",
    ...range,
    limit: 1,
    parses: hasNoConversation,
  });
  return hasNoConversation && (traces.data?.traces.length ?? 0) > 0;
}
