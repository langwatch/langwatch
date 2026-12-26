/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
import { describe, expect, it } from "vitest";

import {
  batchConversationSpansOf,
  isInBatchConversationSpan,
} from "../evaluation-batch-item.rules.ts";

const windowOf = ({
  monitorId = "a",
  end,
  byConversation = true,
}: {
  monitorId?: string;
  end: number;
  byConversation?: boolean | null;
}) => ({ monitorId, periodEndMs: end, byConversation });

describe("batchConversationSpansOf", () => {
  /** @scenario "The results count each window in the unit it was judged in" */
  it("joins an evaluation's windows in a row and ends a span at one that counts traces", () => {
    const spans = batchConversationSpansOf([
      windowOf({ end: 1, byConversation: null }),
      windowOf({ end: 2 }),
      windowOf({ end: 3 }),
      windowOf({ end: 4 }),
      windowOf({ end: 5, byConversation: false }),
      windowOf({ end: 6 }),
      windowOf({ monitorId: "b", end: 7 }),
    ]);

    expect(spans).toEqual([
      { monitorId: "a", firstEndMs: 2, lastEndMs: 4 },
      { monitorId: "a", firstEndMs: 6, lastEndMs: 6 },
      { monitorId: "b", firstEndMs: 7, lastEndMs: 7 },
    ]);
    const isIn = (monitorId: string, periodEndMs: number) =>
      isInBatchConversationSpan({ spans, monitorId, periodEndMs });
    expect([isIn("a", 3), isIn("a", 5), isIn("b", 3)]).toEqual([true, false, false]);
  });
});
