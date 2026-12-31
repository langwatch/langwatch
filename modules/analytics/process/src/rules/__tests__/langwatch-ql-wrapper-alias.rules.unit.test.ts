/**
 * The name a wrapper reads the caller's statement under.
 * @see specs/lwql/isolation.feature
 */
import { describe, expect, it } from "vitest";

import { wrapperAlias } from "../langwatch-ql-wrapper-alias.rules.ts";

describe("given a statement a wrapper reads as a subquery", () => {
  describe("when the statement does not hold the wrapper's name", () => {
    it("keeps the usual name, also where a longer word contains it", () => {
      expect(wrapperAlias({ sql: "SELECT quantity AS q1 FROM traces", base: "q" })).toBe("q");
    });
  });

  describe("when the statement holds the wrapper's name", () => {
    it.each(["SELECT 1 AS q", "SELECT 1 AS `q`", 'SELECT 1 AS "q"', "SELECT t.q FROM t"])(
      "takes the next free name for %s",
      (sql) => {
        expect(wrapperAlias({ sql, base: "q" })).toBe("q_2");
      },
    );

    it("reads a name spelt with an escape as ClickHouse does", () => {
      const sql = "SELECT 'q' AS label, 7 AS `\\x71_2` FROM traces";

      expect(wrapperAlias({ sql, base: "q" })).toBe("q_3");
    });

    it("skips a numbered name the statement holds too", () => {
      expect(wrapperAlias({ sql: "SELECT 1 AS q, 2 AS q_2", base: "q" })).toBe("q_3");
    });
  });
});
