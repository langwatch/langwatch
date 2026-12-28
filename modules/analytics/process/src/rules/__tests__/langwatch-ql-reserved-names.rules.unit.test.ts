/**
 * A backslash makes the reserved-name checks parse the statement, never refuse it by itself:
 * only a name holding an escape is refused, whatever it spells.
 * @see specs/lwql/query-params.feature
 * @see specs/lwql/dedup-floor.feature
 */
import { describe, expect, it } from "vitest";

import {
  assertNoReservedNameAssigned,
  assertNoTwinParameterNamed,
} from "../langwatch-ql-reserved-names.rules.ts";

const LITERALS_WITH_A_BACKSLASH = [
  [
    "a regular expression",
    String.raw`SELECT count() AS n FROM traces WHERE match(TraceName, '\\d+')`,
  ],
  ["a LIKE pattern", String.raw`SELECT count() AS n FROM traces WHERE TraceName LIKE 'a\\_b'`],
] as const;

const ESCAPED_ALIAS = String.raw`SELECT 1 AS "a\x41"`;

/** The refusal `check` throws, or undefined when it lets the statement through. */
function refusalOf(check: () => void): unknown {
  try {
    check();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("assertNoReservedNameAssigned", () => {
  describe("given a backslash inside a string literal", () => {
    /** @scenario "QP15b SQL that assigns or aliases a reserved name is refused at every door" */
    it.each(LITERALS_WITH_A_BACKSLASH)("lets %s run", (_shape, sql) => {
      expect(refusalOf(() => assertNoReservedNameAssigned(sql))).toBeUndefined();
    });
  });

  describe("given an alias spelt with an escape that spells no reserved name", () => {
    /** @scenario "QP15b SQL that assigns or aliases a reserved name is refused at every door" */
    it("refuses it, naming the alias as written", () => {
      expect(refusalOf(() => assertNoReservedNameAssigned(ESCAPED_ALIAS))).toMatchObject({
        code: "lwql_reserved_parameter_supplied",
        meta: { parameters: [String.raw`a\x41`] },
      });
    });
  });
});

describe("assertNoTwinParameterNamed", () => {
  describe("given a backslash inside a string literal", () => {
    /** @scenario "A request cannot supply, declare or assign a twin's own parameter" */
    it.each(LITERALS_WITH_A_BACKSLASH)("lets %s run", (_shape, sql) => {
      expect(refusalOf(() => assertNoTwinParameterNamed({ sql }))).toBeUndefined();
    });
  });

  describe("given an alias spelt with an escape that spells no twin parameter", () => {
    /** @scenario "A request cannot supply, declare or assign a twin's own parameter" */
    it("refuses it, naming the alias as written", () => {
      expect(refusalOf(() => assertNoTwinParameterNamed({ sql: ESCAPED_ALIAS }))).toMatchObject({
        code: "lwql_reserved_parameter_supplied",
        meta: { parameters: [String.raw`a\x41`] },
      });
    });
  });
});
