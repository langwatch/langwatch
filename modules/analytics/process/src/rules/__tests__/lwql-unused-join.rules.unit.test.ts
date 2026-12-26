/**
 * @vitest-environment node
 * A statement that reads no joined column of a view is sent to its unjoined twin, and only then.
 * @see modules/analytics/specs/lwql-unused-join.feature
 */
import { describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { validateLangWatchQL } from "../../langwatch-ql/__tests__/lwql-validate.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { skipUnusedLangWatchQLJoins, unjoinedViewNames } from "../lwql-unused-join.rules.ts";
import { LWQL_VIEW_CATALOG, pickLwqlViewByName } from "../lwql-view-catalog.rules.ts";

const VIEW = "coding_session_events";
const TWIN = `${VIEW}__unjoined`;

const walk = (sql: string) =>
  validateLangWatchQL({
    sql,
    allowedTables: [`lwql.${VIEW}`, "lwql.coding_sessions", "lwql.coding_tool_results"],
    gatedColumns: [],
    defaultDatabase: "lwql",
  });

/** `scoped` as it is sent, decided on the validator's walk of `sql` as a caller wrote it. */
function send(sql: string, scoped = sql): string {
  const walked = walk(sql);
  if (!walked.ok) throw new Error(`refused: ${JSON.stringify(walked.violations)}`);
  return skipUnusedLangWatchQLJoins({
    sql: scoped,
    database: "lwql",
    views: LWQL_VIEW_CATALOG,
    blocks: walked.blocks,
  });
}

describe("given a statement that reads no joined column of coding_session_events", () => {
  /** @scenario "A statement that reads no joined column is sent to the unjoined twin" */
  it.each([
    [
      "bare",
      `SELECT Model, sum(CostUsd) AS cost FROM ${VIEW} GROUP BY Model`,
      `SELECT Model, sum(CostUsd) AS cost FROM ${TWIN} AS ${VIEW} GROUP BY Model`,
    ],
    [
      "qualified by its bare name",
      `SELECT ${VIEW}.Model FROM ${VIEW}`,
      `SELECT ${VIEW}.Model FROM ${TWIN} AS ${VIEW}`,
    ],
    [
      "aliased and database-qualified",
      `SELECT e.Model FROM lwql.${VIEW} AS e WHERE (e.CostUsd > 0)`,
      `SELECT e.Model FROM lwql.${TWIN} AS e WHERE (e.CostUsd > 0)`,
    ],
    [
      "aliased before a parenthesised WHERE",
      `SELECT Model FROM ${VIEW} e WHERE (CostUsd > 0)`,
      `SELECT Model FROM ${TWIN} e WHERE (CostUsd > 0)`,
    ],
    ["a bare count(*)", `SELECT count(*) FROM ${VIEW}`, `SELECT count(*) FROM ${TWIN} AS ${VIEW}`],
    [
      "behind a WITH",
      `WITH calls AS (SELECT Model FROM ${VIEW}) SELECT Model FROM calls`,
      `WITH calls AS (SELECT Model FROM ${TWIN} AS ${VIEW}) SELECT Model FROM calls`,
    ],
    [
      "in both branches of a UNION",
      `SELECT Model FROM ${VIEW} LIMIT 1 UNION ALL SELECT Agent FROM ${VIEW} LIMIT 1`,
      `SELECT Model FROM ${TWIN} AS ${VIEW} LIMIT 1 UNION ALL SELECT Agent FROM ${TWIN} AS ${VIEW} LIMIT 1`,
    ],
    [
      "in a self-join",
      `SELECT a.Model FROM ${VIEW} AS a INNER JOIN ${VIEW} AS b ON a.SessionId = b.SessionId`,
      `SELECT a.Model FROM ${TWIN} AS a INNER JOIN ${TWIN} AS b ON a.SessionId = b.SessionId`,
    ],
  ])("reads the unjoined twin: %s", (_, sql, expected) => {
    expect(send(sql)).toBe(expected);
  });

  /** @scenario "A member window's own star does not keep the join" */
  it("reads the twin inside a member window, whose star is not the caller's", () => {
    const sql = `SELECT Model FROM ${VIEW}`;
    const scoped = scopeLangWatchQL({
      sql,
      database: "lwql",
      views: LWQL_VIEW_CATALOG,
      memberWindows: [{ projectId: "project-1", from: Date.parse("2026-03-01T00:00:00.000Z") }],
      projectIds: ["project-1"],
    });
    const windowed = `(SELECT * FROM ${VIEW} WHERE `;

    expect(scoped).toContain(windowed);
    expect(send(sql, scoped)).toBe(
      scoped.replace(windowed, `(SELECT * FROM ${TWIN} AS ${VIEW} WHERE `),
    );
  });
});

describe("given a statement that may read a joined column of coding_session_events", () => {
  /** @scenario "A statement that may read a joined column keeps the join" */
  it.each([
    ["the projection", `SELECT Attributes['a'] AS a FROM ${VIEW}`],
    ["another case, which ClickHouse then refuses", `SELECT attributes FROM ${VIEW}`],
    ["a qualifier", `SELECT e.Attributes FROM ${VIEW} AS e`],
    ["a database qualifier", `SELECT lwql.${VIEW}.Attributes FROM lwql.${VIEW}`],
    ["a column alias", `SELECT Attributes AS a FROM ${VIEW} WHERE a['x'] = 'y'`],
    ["a subcolumn", `SELECT Attributes.keys FROM ${VIEW}`],
    ["a quoted subcolumn", `SELECT \`Attributes.keys\` FROM ${VIEW}`],
    ["a subquery", `SELECT a FROM (SELECT Attributes['a'] AS a FROM ${VIEW})`],
    ["outside a subquery's star", `SELECT Attributes FROM (SELECT * FROM ${VIEW})`],
    ["a WITH", `WITH t AS (SELECT Attributes['a'] AS a FROM ${VIEW}) SELECT a FROM t`],
    [
      "one branch of a UNION",
      `SELECT Model FROM ${VIEW} LIMIT 1 UNION ALL SELECT Attributes['a'] FROM ${VIEW} LIMIT 1`,
    ],
    ["USING", `SELECT a.Model FROM ${VIEW} AS a INNER JOIN ${VIEW} AS b USING (Attributes)`],
    [
      "ON",
      `SELECT a.Model FROM ${VIEW} AS a INNER JOIN ${VIEW} AS b ON a.Attributes = b.Attributes`,
    ],
    ["WHERE", `SELECT count() FROM ${VIEW} WHERE Attributes['a'] = 'b'`],
    ["PREWHERE", `SELECT count() FROM ${VIEW} PREWHERE Attributes['a'] = 'b'`],
    ["GROUP BY", `SELECT count() FROM ${VIEW} GROUP BY Attributes['a']`],
    ["HAVING", `SELECT Model FROM ${VIEW} GROUP BY Model HAVING max(length(Attributes)) > 1`],
    ["ORDER BY", `SELECT Model FROM ${VIEW} ORDER BY Attributes['a']`],
    ["LIMIT BY", `SELECT Model FROM ${VIEW} LIMIT 1 BY Attributes['a']`],
    ["an inline window", `SELECT count() OVER (PARTITION BY Attributes['a']) FROM ${VIEW}`],
    ["a named window", `SELECT count() OVER w FROM ${VIEW} WINDOW w AS (ORDER BY Attributes['a'])`],
    ["a lambda", `SELECT arrayMap(k -> Attributes[k], ['a']) FROM ${VIEW}`],
    ["a star", `SELECT * FROM ${VIEW}`],
    ["a qualified star", `SELECT e.* FROM ${VIEW} AS e`],
    ["a star without it", `SELECT * EXCEPT (Attributes) FROM ${VIEW}`],
    ["a COLUMNS pattern", `SELECT COLUMNS('^A') FROM ${VIEW}`],
    ["a COLUMNS list", `SELECT COLUMNS(Model, Attributes) FROM ${VIEW}`],
    ["the view's row as a value", `SELECT toString(e) FROM ${VIEW} AS e`],
    ["the view's name as a value", `SELECT toString(${VIEW}) FROM ${VIEW}`],
    ["columns named by position", `SELECT c FROM ${VIEW} AS e (a, b, c)`],
    ["a NATURAL JOIN", `SELECT Model FROM ${VIEW} NATURAL JOIN coding_sessions`],
    ["a lowercase natural join", `SELECT Model FROM ${VIEW} natural join coding_sessions`],
  ])("is sent as written: %s", (_, sql) => {
    expect(send(sql)).toBe(sql);
  });

  /** @scenario "A view read twice keeps both joins when either read uses a joined column" */
  it("keeps both joins when only one of two reads uses Attributes", () => {
    const sql =
      `SELECT a.Model FROM ${VIEW} AS a INNER JOIN ` +
      `(SELECT SessionId FROM ${VIEW} WHERE Attributes['a'] = 'b') AS b ON a.SessionId = b.SessionId`;

    expect(send(sql)).toBe(sql);
  });

  /** @scenario "A statement that may read a joined column keeps the join" */
  it("is sent as written when nothing walked it", () => {
    const sql = `SELECT Model FROM ${VIEW}`;

    expect(
      skipUnusedLangWatchQLJoins({ sql, database: "lwql", views: LWQL_VIEW_CATALOG, blocks: [] }),
    ).toBe(sql);
  });
});

describe("given a statement whose names the twin would break", () => {
  /** @scenario "A name the unjoined twin would break keeps the join" */
  it.each([
    ["a column as database.view.column", `SELECT lwql.${VIEW}.Model FROM lwql.${VIEW}`],
    ["a WITH spelt like the view", `WITH ${VIEW} AS (SELECT 1 AS n) SELECT n FROM ${VIEW}`],
    [
      "a WITH spelt like the view in upper case",
      `WITH ${VIEW.toUpperCase()} AS (SELECT 1 AS n) SELECT n FROM ${VIEW.toUpperCase()}`,
    ],
    ["a SELECT alias spelt like the view", `SELECT count() AS ${VIEW} FROM ${VIEW}`],
    ["a quoted view name", `SELECT Model FROM \`${VIEW}\``],
    ["the view twice in one FROM, unaliased", `SELECT count() FROM ${VIEW} CROSS JOIN ${VIEW}`],
    ["the view twice in a comma join", `SELECT count() FROM ${VIEW}, lwql.${VIEW}`],
    [
      "another source aliased like the view",
      `SELECT count() FROM ${VIEW} CROSS JOIN coding_sessions AS ${VIEW}`,
    ],
  ])("is sent as written: %s", (_, sql) => {
    expect(send(sql)).toBe(sql);
  });
});

describe("given the catalog's joined views", () => {
  const names = {
    database: "lwql",
    restrictedUser: "reader",
    settingsProfile: "profile",
    keyMapTable: "key_map",
    tenantSetting: "custom_tenant",
  };
  const view = pickLwqlViewByName(VIEW);
  if (!view) throw new Error(`${VIEW} is not in the catalog`);
  const statements = LangWatchQLViewProvisioningService.create().setupStatements({
    names,
    sourceDatabase: "langwatch",
    views: [view],
    dedup: SHIPPED_LWQL_DEDUP,
  });
  const statementOf = (name: string) =>
    statements.find((statement) => statement.startsWith(`CREATE OR REPLACE VIEW lwql.${name}\n`)) ??
    "";
  const projectionOf = (statement: string) =>
    [...statement.matchAll(/^ {2}.* AS `(\w+)`,?$/gm)].map(([line, name]) => ({
      name,
      line: line.replace(/,$/, ""),
    }));

  /** @scenario "Only a join proven to match at most one row has an unjoined twin" */
  it("gives coding_session_events alone an unjoined twin", () => {
    expect(unjoinedViewNames(LWQL_VIEW_CATALOG)).toEqual([TWIN]);
    expect(LWQL_VIEW_CATALOG.filter(({ join }) => join).map(({ name }) => name)).toEqual(
      expect.arrayContaining([VIEW, "coding_tool_results"]),
    );

    const sql = "SELECT ToolName FROM coding_tool_results";
    expect(send(sql)).toBe(sql);
  });

  /** @scenario "Only a join proven to match at most one row has an unjoined twin" */
  it("renders the twin as the view without its join and Attributes, under the invoker's policies", () => {
    const [joined, twin] = [statementOf(VIEW), statementOf(TWIN)];

    expect(joined).toContain("LEFT JOIN");
    expect(twin).not.toContain("JOIN");
    expect(twin).not.toContain("declared.");
    expect(twin).toContain("SQL SECURITY INVOKER");
    const from = "FROM langwatch.coding_agent_session_events AS src FINAL";
    expect(twin).toContain(from);
    // Whatever the view keeps out after its join, removed traces included, the twin does too.
    const afterFrom = twin.slice(twin.indexOf(from) + from.length);
    expect(afterFrom).toContain("trace_removals");
    expect(joined.endsWith(afterFrom)).toBe(true);
    expect(projectionOf(twin).length).toBeGreaterThan(1);
    expect(projectionOf(twin)).toEqual(
      projectionOf(joined).filter(({ name }) => name !== "Attributes"),
    );
  });

  /** @scenario "A caller cannot read the unjoined twin directly" */
  it.each([
    `SELECT Model FROM ${TWIN}`,
    `SELECT Model FROM lwql.${TWIN} AS e`,
    `SELECT Model FROM (SELECT Model FROM \`${TWIN}\`)`,
  ])("refuses a caller naming the twin: %s", (sql) => {
    const walked = walk(sql);

    expect(walked.ok ? [] : walked.violations.map(({ code }) => code)).toEqual([
      "TABLE_NOT_ALLOWED",
    ]);
  });
});
