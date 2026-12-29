/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { assertPlainStatementShapes } from "../langwatch-ql-query-scope.rules.ts";
import { mayHoldSetTest } from "../langwatch-ql-set-operand.rules.ts";

describe("mayHoldSetTest", () => {
  /** @scenario "A set membership test names its set with a subquery" */
  it.each(["in", "notIn", "globalIn", "globalNotIn"])(
    "trips on the %s function, which the plain-statement check then refuses",
    (name) => {
      const sql = `SELECT count() FROM analytics.spans WHERE ${name}(TraceId, analytics.traces)`;

      expect(mayHoldSetTest(sql)).toBe(true);
      expect(() => assertPlainStatementShapes({ sql, views: [], database: "analytics" })).toThrow(
        expect.objectContaining({
          meta: { violations: [expect.objectContaining({ code: "IN_TABLE_OPERAND" })] },
        }),
      );
    },
  );

  it("passes a statement with no set test word", () => {
    expect(mayHoldSetTest("SELECT count() FROM traces")).toBe(false);
  });
});
