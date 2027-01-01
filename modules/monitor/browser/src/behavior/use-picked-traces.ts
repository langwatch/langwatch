/**
 * The traces a member picked by hand for Test it: what is read in place of the query's latest
 * matches. Kept for as long as the editor is open; a batch reads its whole window, so they rest.
 */
import { pickedIdsOf, pickedStatementOf } from "@langwatch/monitor-contract/draft";
import { nowEpochMs } from "@langwatch/time";
import type { PickedTrace } from "@langwatch/trace-client";
import { useState } from "react";

import {
  pickedLeftOutOf,
  pickedRowCountOf,
  pickedTitleOf,
  pickedWindowOf,
} from "../model/picked-test-traces.ts";
import type { TestReads } from "./use-online-evaluation-test.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

const NONE: readonly PickedTrace[] = [];

export function usePickedTraces({
  what,
  isTopics,
  leaveBatch,
}: {
  what: Pick<WhatToEvaluate, "isBatch" | "level" | "sentStatement">;
  /** Whether it groups a whole range into topics. */
  isTopics: boolean;
  /** The press that judges each item as it arrives, rather than in batches. */
  leaveBatch: Readonly<{ label: string; onFix: () => void }>;
}) {
  // When they were picked ends a conversation's range, so the range stays the same between reads.
  const [{ traces, at }, setPicked] = useState({ traces: NONE, at: 0 });
  const { isBatch, level, sentStatement } = what;
  const isConversation = level === "conversation";
  const isOn = traces.length > 0 && !isBatch && !isTopics;
  const query = { statement: sentStatement, item: level };
  const ids = isOn ? pickedIdsOf({ ...query, picked: traces }) : [];
  const statement = ids.length > 0 ? pickedStatementOf({ ...query, ids }) : undefined;
  const count = pickedRowCountOf({ picked: traces, isConversation });
  const reads: TestReads | undefined = isOn
    ? {
        window: pickedWindowOf({ picked: traces, isConversation, now: at }),
        limit: Math.max(count, 1),
      }
    : undefined;
  return {
    isOn,
    /** The query over the picked traces alone; undefined while none are, or none can be read. */
    statement,
    reads,
    /** Said in place of a list when nothing picked can be read. */
    blockedReason:
      isOn && statement === undefined
        ? pickedLeftOutOf({ picked: traces, listed: 0, isConversation })
        : undefined,
    leftOutNoteOf: (listed: number | undefined) =>
      statement === undefined
        ? undefined
        : pickedLeftOutOf({ picked: traces, listed, isConversation }),
    picking: {
      picked: isOn ? traces : NONE,
      title: pickedTitleOf({
        count: count === 0 ? traces.length : count,
        noun: isConversation && count > 0 ? "conversations" : "traces",
      }),
      onPick: (next: readonly PickedTrace[]) => setPicked({ traces: next, at: nowEpochMs() }),
      blocked: blockedOf({ isBatch, isTopics, leaveBatch }),
    },
  };
}

function blockedOf({
  isBatch,
  isTopics,
  leaveBatch,
}: {
  isBatch: boolean;
  isTopics: boolean;
  leaveBatch: Readonly<{ label: string; onFix: () => void }>;
}) {
  if (isTopics) return { reason: "Topic clustering reads the whole range at once." };
  if (isBatch) return { reason: "A batch reads its whole window at once.", fix: leaveBatch };
  return undefined;
}
