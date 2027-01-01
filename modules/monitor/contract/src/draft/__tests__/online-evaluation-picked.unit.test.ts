/** @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature */
import { describe, expect, it } from "vitest";

import { pickedIdsOf, pickedStatementOf } from "../online-evaluation-picked.ts";

const PICKED = [
  { traceId: "t1", conversationId: "c1" },
  { traceId: "t2", conversationId: "c1" },
  { traceId: "it's" },
];
const pickedIn = (statement: string, item: "trace" | "conversation" = "trace") =>
  pickedStatementOf({
    statement,
    item,
    ids: pickedIdsOf({ statement, item, picked: PICKED }),
  });

describe("given traces picked for Test it", () => {
  /** @scenario "The picked traces take the place of the query's own conditions" */
  it("reads the picked traces in place of the query's own conditions", () => {
    expect(
      pickedIn("SELECT TraceId, Input AS input\nFROM traces\nWHERE Model = 'a' AND Cost > 1"),
    ).toBe("SELECT TraceId, Input AS input\nFROM traces\nWHERE TraceId IN ('t1', 't2', 'it\\'s')");
  });

  /** @scenario "The picked traces take the place of the query's own conditions" */
  it("keeps its grouping and order, and a WHERE inside a selection", () => {
    const statement =
      "SELECT TraceId, (SELECT max(x) FROM s WHERE y = 1) AS top FROM traces WHERE a = 1 GROUP BY TraceId ORDER BY top";
    expect(pickedIn(statement)).toBe(
      "SELECT TraceId, (SELECT max(x) FROM s WHERE y = 1) AS top FROM traces\nWHERE TraceId IN ('t1', 't2', 'it\\'s')\nGROUP BY TraceId ORDER BY top",
    );
  });

  /** @scenario "The picked traces take the place of the query's own conditions" */
  it("reads each conversation once over conversations, and nothing where no trace has one", () => {
    const statement = "SELECT TraceId, ConversationId FROM conversations";
    expect(pickedIn(statement, "conversation")).toBe(
      `${statement}\nWHERE ConversationId IN ('c1')`,
    );
    expect(pickedIdsOf({ statement, item: "conversation", picked: [{ traceId: "t1" }] })).toEqual(
      [],
    );
  });
});
