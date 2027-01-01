/**
 * One request to Langy about a statement: its text, the ask and what came of it. The answer lands
 * on the statement as it is then, and is dropped when the statement changed or the request closed.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import type { MonitorQueryRewrite } from "@langwatch/monitor-contract";
import { useEffect, useRef, useState } from "react";

import { monitorApi } from "../monitor-api.ts";
import type { WhatToEvaluate } from "../use-what-to-evaluate.ts";

export type LangyRequest = Readonly<{
  text: string;
  write: (text: string) => void;
  canAsk: boolean;
  isReading: boolean;
  /** Why the last ask failed; undefined while none did. */
  error: unknown;
  /** Langy's last answer, applied or not. */
  answer: MonitorQueryRewrite | undefined;
  /** Whether the member changed the statement before Langy answered. */
  hasMoved: boolean;
  ask: (
    project: Readonly<{
      projectId: string;
      spanNames: string[];
      metadataKeys: string[];
    }>,
  ) => void;
  /** Empties the request and drops an answer still on its way. */
  clear: () => void;
}>;

export function useLangyRequest({
  what,
  onRewritten,
}: {
  what: WhatToEvaluate;
  onRewritten: (statement: string) => void;
}): LangyRequest {
  const rewrite = monitorApi.monitors.rewriteQuery.useMutation();
  const [text, setText] = useState("");
  const [hasMoved, setHasMoved] = useState(false);
  // The answer lands on the statement and tab as they are then, not as they were when asked.
  const latest = useRef({ statement: what.statement, onRewritten });
  useEffect(() => {
    latest.current = { statement: what.statement, onRewritten };
  });

  const request = text.trim();
  const canAsk = request.length > 0 && what.statement.trim().length > 0;
  const write = (next: string) => {
    setText(next);
    setHasMoved(false);
    rewrite.reset();
  };

  return {
    text,
    write,
    canAsk,
    isReading: rewrite.isPending,
    error: rewrite.isError ? rewrite.error : undefined,
    answer: rewrite.data,
    hasMoved,
    ask: (project) => {
      if (rewrite.isPending || !canAsk) return;
      setHasMoved(false);
      const asked = what.statement;
      rewrite.mutate(
        {
          ...project,
          level: what.savedLevel,
          query: what.sentStatement,
          ...(what.isBatch ? { schedule: what.schedule } : {}),
          request,
        },
        {
          onSuccess: (answer) => {
            if (answer.outcome !== "rewritten") return;
            if (latest.current.statement === asked) latest.current.onRewritten(answer.query);
            else setHasMoved(true);
          },
        },
      );
    },
    clear: () => write(""),
  };
}
