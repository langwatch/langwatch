/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import { describe, expect, it } from "vitest";

import { cleanedUpgradeText, findDatabaseCodes } from "../staff-access-upgrade-text.rules.ts";

const TENANT = "project_0003BmtPDMbTUvJsyhs8xkBn2q6cE";
/** As goose v3.26 prints a statement ClickHouse refused. */
const GOOSE_FAILURE =
  'goose run: ERROR 00126_x.sql: failed to run SQL migration: failed to execute SQL query "ALTER TABLE users ADD COLUMN \\"open\\" String": code: 241, message: Memory limit exceeded';
/** As Prisma stores a failed migration in its own table, which seeds the ledger. */
const PRISMA_LOG = `A migration failed to apply. New migrations cannot be applied before the error is recovered from. Read more about how to resolve migration issues in a production database: https://pris.ly/d/migrate-resolve

Migration name: 20261201000000_foo

Database error code: 42P07

Database error:
ERROR: relation "Foo_idx" already exists

DbError { severity: "ERROR", code: SqlState(E42P07) }`;
/** As the runner stores \`prisma migrate deploy\`'s output. */
const PRISMA_OUTPUT = `prisma migrate deploy to 3.24.0 failed (P3018): Prisma schema loaded from prisma/schema.prisma
Datasource "db": PostgreSQL database "app", schema "public" at "localhost:5432"

12 migrations found in prisma/migrations

Applying migration \`20261201000000_foo\`
Error: P3018

${PRISMA_LOG}`;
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
    "Update failed: the worker couldn't reach the server with this setting",
    "The step failed: code: 241, message: Memory limit exceeded",
    "Request failed with status code 503",
    "HTTP 503 from the server",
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
    ["value 'name of the user' is invalid", "value …"],
    ["Cannot insert row for Jane Doe: SELECT name FROM users", "Cannot insert row for …"],
    ["error at jane@example.com, phone 5550123", "error at …"],
    ["connect ECONNREFUSED 10.0.12.4:5432", "connect ECONNREFUSED …"],
    [
      'duplicate key value violates unique constraint "User_email_key" DETAIL: Key (email)=(jane@example.com) already exists.',
      "duplicate key value violates unique constraint …",
    ],
    ["Unknown setting token=abcd", "Unknown setting …"],
    ["value 'user' is invalid", "value …"],
    ["value 'Jane's user account' is invalid", "value …"],
    ['unexpected "user name of the account', "unexpected …"],
    [
      "Cannot parse string 'our clients\\' account is closed, last order 500 rows' as DateTime",
      "Cannot parse …",
    ],
    ["Cannot parse 'our clients' account is closed, last order 500 rows'", "Cannot parse …"],
    ['Cannot parse "our \\"open\\" order is closed" as read', "Cannot parse …"],
    ["Cannot parse `our ` order is closed`", "Cannot parse …"],
    ["Cannot parse “our order” is closed", "Cannot parse …"],
    [`tenant "${TENANT}" failed on 'the open' order`, `tenant ${TENANT} failed on …`],
    ['Unknown value "project_JaneDoe5550123456" in row', "Unknown value …"],
    ["Unknown value project_JaneDoe5550123456 in row", "Unknown value … in row"],
    ["Your verification code 4821 expired", "… code … expired"],
    ["zip code 90210 is invalid", "… code … is invalid"],
    ["the order status 200 is closed", "the order status … is closed"],
    ["value '62' is closed", "value …"],
    [
      "Syntax error: failed at position 1 (select): select name from users where status = open and value in (user, 555 rows)",
      "Syntax error: failed …",
    ],
    [
      "Raw query failed. Code: `40001`. Message: `ERROR`",
      "Raw query failed. Code: 40001. Message: …",
    ],
    [
      "\nInvalid `prisma.project.findMany()` invocation:\n\n\nCan't reach database server at `db:5432`",
      "Invalid … invocation: Can't reach database server at …",
    ],
    ['column "x" of relation "Foo" does not exist', "column … does not exist"],
    ['relation "Foo" already exists', "relation … already exists"],
    ['column "x" of relation "Foo" contains null values', "column … contains null values"],
    [
      'null value in column "x" violates not-null constraint',
      "null value in column … violates not-null constraint",
    ],
    [
      'could not extend file "base/1": No space left on device',
      "could not … file … No space left on device",
    ],
    ['relation "Foo" is the user', "relation …"],
    [`tenant "${TENANT}" does not exist`, `tenant ${TENANT} does not exist`],
    [
      GOOSE_FAILURE,
      "… run: ERROR … failed to run SQL migration: failed to execute SQL query … code: 241, message: Memory limit exceeded",
    ],
    [
      "failed to execute SQL query \"the user\": code: 241, message: closed on 'the user'",
      "failed to execute SQL query … code: 241, message: closed on …",
    ],
    [
      'failed to execute SQL query "the user" code: 241, message: closed',
      "failed to execute SQL query …",
    ],
    [
      PRISMA_LOG,
      "A migration failed to … cannot be … before the error is … from. Read more about … to … migration … in a … database: … Migration name: … Database error code: 42P07 Database error: ERROR: relation …",
    ],
    ["column too long (email)=(open user account) already exists", "column too long …"],
  ])("withholds what it does not know: %s", (text, message) => {
    expect(messageOf(text)).toBe(message);
  });

  /** @scenario "An upgrade error's own wording is kept and everything else withheld" */
  it.each([
    "select name, user",
    "SELECT(name) and user",
    "WITH open AS (SELECT(name)) and user",
    "with open as (user)",
    "with open (name, user) as user",
    "with recursive open as (user)",
    "INSERT INTO users",
    "insert into users",
    "merge into users",
    "delete from users",
    "update users set name",
    "OPTIMIZE TABLE users",
    "DROP TABLE users",
    "TRUNCATE users",
    "truncate users",
    "INSERT the user",
    "ALTER the user",
    "CREATE the user",
    "DELETE the user",
    "UPDATE the user",
    "WITH the user",
    "OPTIMIZE the user",
    "DROP the user",
    "MERGE the user",
    "RENAME the user",
    "GRANT the user",
    "EXPLAIN the user",
    "VALUES the user",
    "FROM the user",
    "WHERE the user",
    "alter table users",
    "create table users",
    "drop table users",
    "optimize table users",
    "rename table users",
    "drop view users",
    "drop index users",
    "drop database users",
    "drop dictionary users",
    "drop function users",
    "drop role users",
    "drop schema users",
    "create or replace table users",
    "create temporary table users",
    "create materialized view users",
    "create unique index users",
    "from orders final open",
    "from orders join open",
    "from orders prewhere open",
    "from orders where open",
    "before: the user",
    "context: the user",
    "DETAIL: the user",
    "hint: the user",
    "query: the user",
    "sql: the user",
    "statement: the user",
    "value: the user",
    "values: the user",
    "line 1: the user",
    "Row 1: the user",
    "key (the user)",
    "values (the user)",
    "{the user}",
    "=(the user)",
    "= [the user]",
    "at position the user",
    "failing row contains the user",
    "in scope the user",
    "parsed text the user",
    "value of the user",
  ])("withholds everything from a statement or a row on: %s", (tail) => {
    expect(messageOf(`The step failed: ${tail} is closed`)).toBe("The step failed: …");
  });

  it("reads a long run of brackets in one pass", () => {
    const startedAt = performance.now();
    expect(messageOf(`${")".repeat(200_000)}x`)).toBe("…");
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it("reads only the start of a text that runs to megabytes", () => {
    const { message, withheldWords } = cleanedUpgradeText({ text: "with a (".repeat(200_000) });
    expect(message).toMatch(/^with a \(with a .* …$/);
    expect(withheldWords).toBeGreaterThan(399_000);
    const code = `${" ".repeat(20_000)}(MEMORY_LIMIT_EXCEEDED)`;
    expect(findDatabaseCodes({ text: code })).toEqual([]);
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
    ["value 'the users' Code: 40001 failed' is invalid", []],
    ["value 'the users' code: 241, message: failed' is invalid", []],
    ['value "the \\" SQLSTATE 40001 " is invalid', []],
    ["your zip code 40001 is invalid", []],
    ["zip Code: 9021. is invalid", []],
    ["goose exited: code: 241, message: Memory limit exceeded", ["clickhouse_241"]],
    [
      "\nInvalid `prisma.$queryRaw()` invocation:\n\n\nRaw query failed. Code: `40P01`. Message: `ERROR`",
      ["postgres_40P01"],
    ],
    ["ERROR: canceling statement due to lock timeout (SQLSTATE 55P03)", ["postgres_55P03"]],
    ["ERROR: raised by a guard (SQLSTATE P0001)", ["postgres_P0001"]],
    ["SQLSTATE 90210 is invalid", []],
    [PRISMA_LOG, ["postgres_42P07"]],
    [PRISMA_OUTPUT, ["prisma_P3018", "postgres_42P07"]],
    ["value 'the users' Database error code: 42P07 is invalid", []],
    [GOOSE_FAILURE, ["clickhouse_241"]],
    ["value 'x' failed to execute SQL query \"x\": code: 241, message: closed", []],
    ["Database temporarily unavailable", []],
  ])("reads %s", (text, codes) => {
    expect(findDatabaseCodes({ text })).toEqual(codes);
  });
});
