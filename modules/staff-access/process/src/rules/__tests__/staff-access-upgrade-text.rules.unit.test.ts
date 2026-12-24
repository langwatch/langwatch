/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import { describe, expect, it } from "vitest";

import { cleanedUpgradeText, findDatabaseCodes } from "../staff-access-upgrade-text.rules.ts";

const TENANT = "project_0003BmtPDMbTUvJsyhs8xkBn2q6cE";
const messageOf = (text: string) => cleanedUpgradeText({ text }).message;

describe("cleanedUpgradeText", () => {
  /** @scenario "An upgrade error's own wording is kept and everything else withheld" */
  it.each([
    `Erasure checks of stored error copies wait on tenants no route reaches (${TENANT}); retry the step once they route again.`,
    "The step failed and its checkpoint could not be saved",
    "the run passed its 15-minute deadline; it resumes from its checkpoint",
    "HTTP request URI invalid or too long",
    "Database temporarily unavailable",
    "Too many queries in flight",
    `failed on private:${TENANT}, shared`,
    "Transaction already closed: The timeout for this transaction was 5000 ms",
    "The operation was aborted due to timeout",
  ])("keeps our wording whole: %s", (text) => {
    expect(cleanedUpgradeText({ text })).toEqual({ message: text, withheldWords: 0 });
  });

  /** @scenario "An upgrade error's own wording is kept and everything else withheld" */
  it.each([
    [
      `Stored row run_abc of tenant ${TENANT} changed on every rewrite`,
      `Stored row … of tenant ${TENANT} changed on every rewrite`,
    ],
    [`tenant "${TENANT}" has no known organisation`, `tenant ${TENANT} has no known organisation`],
    [
      "Cannot parse input: expected ',' before: 'Jane Doe owes 500 rows'",
      "Cannot parse input: expected …",
    ],
    ["value 'name of the user' is invalid", "value … is invalid"],
    ["Cannot insert row for Jane Doe: SELECT name FROM users", "Cannot insert row for …"],
    ["error at jane@example.com, phone 5550123", "error at …"],
    ["connect ECONNREFUSED 10.0.12.4:5432", "connect ECONNREFUSED …"],
    [
      'duplicate key value violates unique constraint "User_email_key" DETAIL: Key (email)=(jane@example.com) already exists.',
      "duplicate key value violates unique constraint …",
    ],
    ["Unknown setting token=abcd", "Unknown setting …"],
    ["value 'user' is invalid", "value … is invalid"],
    ["value 'Jane's user account' is invalid", "value …"],
    ['unexpected "user name of the account', "unexpected …"],
  ])("withholds what it does not know: %s", (text, message) => {
    expect(messageOf(text)).toBe(message);
  });

  it("reads a long run of brackets in one pass", () => {
    const startedAt = performance.now();
    expect(messageOf(`${")".repeat(200_000)}x`)).toBe("…");
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it("counts the words it leaves out, and cuts a long text", () => {
    expect(cleanedUpgradeText({ text: "Jane Doe timeout" }).withheldWords).toBe(2);
    expect(cleanedUpgradeText({ text: "failed on 'Jane Doe'" }).withheldWords).toBe(2);
    const cutText = cleanedUpgradeText({ text: "the step failed ".repeat(200) });
    const long = cutText.message;
    expect(cutText.withheldWords).toBe(600 - (long.split(" ").length - 1));
    expect(long.length).toBeLessThanOrEqual(400);
    expect(long.endsWith(" …")).toBe(true);
  });
});

describe("findDatabaseCodes", () => {
  /** @scenario "An upgrade error names its database code" */
  it.each([
    [
      "Code: 241. DB::Exception: too large. (MEMORY_LIMIT_EXCEEDED)",
      ["clickhouse_241", "clickhouse_MEMORY_LIMIT_EXCEEDED"],
    ],
    ["Memory limit exceeded (JANE_DOE)", []],
    ["Transaction expired. P2028", ["prisma_P2028"]],
    ["Raw query failed. Code: `40001`. Message: `ERROR`", ["postgres_40001"]],
    ["Code: JANES", []],
    [
      "Code: 27. DB::Exception: Cannot parse input: expected ',' before: 'P2028'",
      ["clickhouse_27"],
    ],
    ["value 'P2028' or 'Code: 40001' is invalid", []],
    ["Stopped on query: SELECT (MEMORY_LIMIT_EXCEEDED)", []],
    ["value 'Jane's Code: 40001 x' is invalid", []],
    ["Operation failed 'x Code: 40001", []],
    ["query: SELECT 1 -- . (MEMORY_LIMIT_EXCEEDED)", []],
    [
      "Code: 62. DB::Exception: Syntax error: SELECT FROM -- . (MEMORY_LIMIT_EXCEEDED)",
      ["clickhouse_62"],
    ],
    ["Database temporarily unavailable", []],
  ])("reads %s", (text, codes) => {
    expect(findDatabaseCodes({ text })).toEqual(codes);
  });
});
