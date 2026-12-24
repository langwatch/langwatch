import { useMemo } from "react";

import { useLangyLocalControlStore } from "../../../behavior/langy-local-control.store.ts";
import { useLangyStore } from "../../../behavior/langy.store.ts";
import { langyToolCallsAwaitingApproval } from "../../../model/langy-local-waits.ts";

/** The tool calls of the running turn that a pending permission ask is holding. */
export function useLangyAwaitingApproval(): ReadonlySet<string> {
  const toolCalls = useLangyStore((s) => s.turnProjection.turn?.ToolCalls ?? null);
  const live = useLangyLocalControlStore((s) => s.waits);
  return useMemo(() => langyToolCallsAwaitingApproval({ toolCalls, live }), [toolCalls, live]);
}
