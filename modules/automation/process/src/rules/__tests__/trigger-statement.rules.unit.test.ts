import { describe, expect, it } from "vitest";

import { withRowTime } from "../trigger-statement.rules.ts";

const flat = (sql: string) => sql.replaceAll(/\s+/g, " ");
const timed = (sql: string) => flat(withRowTime({ sql, subject: "evaluations" }));

/** @see modules/automation/specs/trigger-match-preview.feature */
describe("withRowTime", () => {
  it.each([
    [
      "SELECT DISTINCT TraceId FROM evaluations WHERE Score < 1",
      "SELECT DISTINCT TraceId , ScheduledAt AS lwql_row_time FROM evaluations WHERE Score < 1",
    ],
    [
      "with 1 AS low select TraceId, 'x from y' AS a, trim(BOTH ' ' FROM Label) AS b from evaluations",
      "with 1 AS low select TraceId, 'x from y' AS a, trim(BOTH ' ' FROM Label) AS b , ScheduledAt AS lwql_row_time from evaluations",
    ],
    [
      "SELECT TraceId, max(Score) AS s FROM evaluations WHERE Score < 1 GROUP BY TraceId",
      "SELECT TraceId, max(Score) AS s , max(ScheduledAt) AS lwql_row_time FROM evaluations WHERE Score < 1 GROUP BY TraceId",
    ],
    [
      "FROM evaluations SELECT TraceId WHERE Score < 1",
      "FROM evaluations SELECT TraceId , ScheduledAt AS lwql_row_time WHERE Score < 1",
    ],
  ])("adds the time after the columns of %s", (sql, expected) => {
    expect(timed(sql)).toBe(expected);
  });

  it("is not commented out by a comment that ends the columns", () => {
    expect(withRowTime({ sql: "SELECT TraceId -- FROM x\nFROM traces", subject: "traces" })).toBe(
      "SELECT TraceId -- FROM x\n, OccurredAt AS lwql_row_time\nFROM traces",
    );
  });
});
