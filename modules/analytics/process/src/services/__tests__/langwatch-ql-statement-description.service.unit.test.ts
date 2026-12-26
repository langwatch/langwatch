/**
 * A stored statement is judged by the real validator over the real catalogue, then described.
 * @see modules/analytics/specs/lwql-statement-description.feature
 */
import type {
  LangWatchQLProtections,
  LangWatchQLStatementDescription,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLStatementDescriptionService } from "../langwatch-ql-statement-description.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const langWatchQL = LangWatchQLService.create({
  runTelemetry: TEST_RUN_TELEMETRY,
  placement: ADMIT_EVERY_PLACEMENT,
  executor: null,
  database: "analytics",
});

const PROJECT: LangWatchQLProtections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  catalogue: EVERY_CATALOGUE_PERMISSION,
};

const descriptions = LangWatchQLStatementDescriptionService.create();

function describeStatement(
  sql: string,
  protections: LangWatchQLProtections = PROJECT,
): LangWatchQLStatementDescription {
  return descriptions.describe({
    sql,
    validate: ({ timeWindow }) =>
      langWatchQL.validate({ projectId: "project-1", protections, sql, timeWindow }),
  });
}

function issueCodes(description: LangWatchQLStatementDescription): string[] {
  return description.valid ? [] : description.issues.map((issue) => issue.code);
}

describe("describeLangWatchQLStatement", () => {
  describe("when the project's data privacy rules restrict captured input", () => {
    /** @scenario "A refusal for hidden content names what the project lacks" */
    it("names input on the column and on the function that returns it", () => {
      const restricted = { ...PROJECT, canSeeCapturedInput: false };
      const refusals = [
        "SELECT TraceId, CapturedInput FROM traces",
        "SELECT TraceId, llm_readable_trace(TraceId, 8000) AS trace FROM traces",
      ].map((sql) => describeStatement(sql, restricted));

      for (const refusal of refusals) {
        expect(refusal).toMatchObject({ valid: false, issues: [{ missingGates: ["input"] }] });
      }
      expect(describeStatement("SELECT TraceId, Nope FROM traces", restricted)).not.toHaveProperty(
        "issues.0.missingGates",
      );
    });
  });

  describe("when a statement over traces filters on metadata and a span", () => {
    /** @scenario "A statement over traces is described condition by condition" */
    it("splits the WHERE into its conditions and names the projection's app function", () => {
      const description = describeStatement(
        "SELECT llm_readable_trace(TraceId, 8000) AS conversation FROM traces " +
          "WHERE Attributes['metadata.channel'] = 'web' " +
          "AND TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'issue_refund')",
      );

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.view).toBe("traces");
      expect(description.conditions.map((condition) => condition.text)).toEqual([
        "Attributes['metadata.channel'] = 'web'",
        "TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'issue_refund')",
      ]);
      expect(description.conditions[0]?.expression).toEqual({
        kind: "call",
        name: "equals",
        arguments: [
          {
            kind: "call",
            name: "arrayElement",
            arguments: [
              { kind: "column", name: "Attributes" },
              { kind: "literal", value: "metadata.channel" },
            ],
          },
          { kind: "literal", value: "web" },
        ],
      });
      const subquery = description.conditions[1]?.expression;
      expect(subquery).toMatchObject({
        kind: "call",
        name: "in",
        arguments: [
          { kind: "column", name: "TraceId" },
          {
            kind: "subquery",
            view: "spans",
            columns: ["TraceId"],
            conditions: [{ text: "SpanName = 'issue_refund'" }],
          },
        ],
      });
      expect(description.selections).toEqual([
        {
          text: "llm_readable_trace(TraceId, 8000) AS conversation",
          alias: "conversation",
          appFunction: "llm_readable_trace",
        },
      ]);
      expect(description.hasLimit).toBe(false);
    });
  });

  describe("when a statement reads the dashboard period parameters", () => {
    /** @scenario "Period parameters are listed and bind without a window" */
    it("is valid and lists both parameters", () => {
      const description = describeStatement(
        "SELECT TraceId FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
          "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
      );

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.parameters.map((parameter) => parameter.name)).toEqual([
        "dashboard_context_period_start",
        "dashboard_context_period_end",
      ]);
      expect(description.conditions[0]?.expression).toMatchObject({
        kind: "call",
        name: "greaterOrEquals",
        arguments: [
          { kind: "column", name: "OccurredAt" },
          { kind: "parameter", name: "dashboard_context_period_start" },
        ],
      });
    });
  });

  describe("when the SQL does not parse", () => {
    /** @scenario "SQL that does not parse is refused with the parser's issue" */
    it("answers not valid with PARSE_FAILED", () => {
      expect(issueCodes(describeStatement("SELECT FROM WHERE"))).toEqual(["PARSE_FAILED"]);
    });
  });

  describe("when a column is not on the view", () => {
    /** @scenario "A column the view does not have is refused by name" */
    it("answers UNKNOWN_COLUMN", () => {
      const description = describeStatement("SELECT TraceId FROM traces WHERE NoSuchColumn = 'x'");

      expect(issueCodes(description)).toEqual(["UNKNOWN_COLUMN"]);
      expect(description.valid ? "" : description.issues[0]?.message).toContain("NoSuchColumn");
    });

    /** @scenario "A column a subquery's view does not have is refused too" */
    it("answers UNKNOWN_COLUMN for a column the subquery's view lacks", () => {
      const description = describeStatement(
        "SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE TraceName = 'x')",
      );

      expect(issueCodes(description)).toEqual(["UNKNOWN_COLUMN"]);
    });

    /** @scenario "A column the view does not have is refused by name" */
    it("answers UNKNOWN_COLUMN for a projection named like its own alias", () => {
      const description = describeStatement("SELECT NoSuchColumn AS NoSuchColumn FROM traces");

      expect(issueCodes(description)).toEqual(["UNKNOWN_COLUMN"]);
    });

    /** @scenario "A column the view does not have is refused by name" */
    it("answers UNKNOWN_COLUMN for a column a WITH expression names", () => {
      const description = describeStatement("WITH NoSuchColumn AS x SELECT x FROM traces");

      expect(issueCodes(description)).toEqual(["UNKNOWN_COLUMN"]);
    });

    it("accepts a select alias and a lambda parameter as names", () => {
      const description = describeStatement(
        "SELECT TraceName AS name FROM traces WHERE name != '' AND arrayExists(m -> m = 'gpt', Models)",
      );

      expect(description.valid).toBe(true);
    });
  });

  describe("when the statement filters in PREWHERE too", () => {
    /** @scenario "PREWHERE conditions are described with the WHERE ones" */
    it("lists the PREWHERE conditions before the WHERE ones", () => {
      const description = describeStatement(
        "SELECT TraceId FROM traces PREWHERE TraceName = 'web' WHERE has(Models, 'gpt-6-luna')",
      );

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions.map((condition) => condition.text)).toEqual([
        "TraceName = 'web'",
        "has(Models, 'gpt-6-luna')",
      ]);
    });
  });

  describe("when the statement also groups", () => {
    /** @scenario "A statement that also groups is described by its WHERE alone" */
    it("lists the WHERE text alone as its condition", () => {
      const description = describeStatement(
        "SELECT TraceId FROM traces WHERE TraceName = 'web' GROUP BY TraceId",
      );

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions.map((condition) => condition.text)).toEqual([
        "TraceName = 'web'",
      ]);
    });
  });

  describe("when the statement groups its value", () => {
    /** @scenario "The GROUP BY expressions are listed as written" */
    it("lists each GROUP BY expression, ALL for GROUP BY ALL, and none without one", () => {
      const grouped = describeStatement(
        "SELECT TraceName, count() AS value FROM traces WHERE SpanCount > 1 GROUP BY TraceName",
      );
      const all = describeStatement(
        "SELECT TraceName, count() AS value FROM traces WHERE SpanCount > 1 GROUP BY ALL",
      );
      const ungrouped = describeStatement(
        "SELECT count() AS value FROM traces WHERE SpanCount > 1",
      );

      expect(grouped.valid && grouped.groupBy).toEqual(["TraceName"]);
      expect(all.valid && all.groupBy).toEqual(["ALL"]);
      expect(ungrouped.valid && ungrouped.groupBy).toBeUndefined();
    });
  });

  describe("when a clause cuts rows past the WHERE", () => {
    const subqueryOf = (description: LangWatchQLStatementDescription) => {
      if (!description.valid) return undefined;
      const expression = description.conditions[0]?.expression;
      return expression?.kind === "call" ? expression.arguments[1] : undefined;
    };

    /** @scenario "Clauses that cut rows past the WHERE are told apart" */
    it("lists HAVING as filtering after the WHERE and marks a narrowed subquery", () => {
      const having = describeStatement(
        "SELECT TraceId FROM evaluations WHERE Passed = 0 GROUP BY TraceId HAVING count() > 5",
      );
      const limited = describeStatement(
        "SELECT TraceId FROM evaluations " +
          "WHERE TraceId IN (SELECT TraceId FROM traces WHERE TotalCost > 0.5 LIMIT 1)",
      );
      const grouped = describeStatement(
        "SELECT TraceId FROM evaluations WHERE TraceId IN " +
          "(SELECT TraceId FROM traces WHERE TotalCost > 0.5 GROUP BY TraceId HAVING count() > 1)",
      );
      const plain = describeStatement(
        "SELECT TraceId FROM evaluations " +
          "WHERE TraceId IN (SELECT TraceId FROM traces WHERE TotalCost > 0.5)",
      );
      const offset = describeStatement("SELECT TraceId FROM traces WHERE TotalCost > 0.5 OFFSET 3");

      expect(having.valid && having.afterWhere).toEqual(["count() > 5"]);
      expect(plain.valid && plain.afterWhere).toBeUndefined();
      expect(subqueryOf(limited)).toMatchObject({ kind: "subquery", narrowed: true });
      expect(subqueryOf(grouped)).toMatchObject({ kind: "subquery", narrowed: true });
      expect(subqueryOf(plain)).not.toHaveProperty("narrowed");
      expect(offset.valid && offset.hasLimit).toBe(true);
    });
  });

  describe("when a literal is an integer too large for a number", () => {
    /** @scenario "An integer literal keeps the digits it was written with" */
    it("keeps it as written, and small integers as numbers", () => {
      const description = describeStatement(
        "SELECT TraceId FROM traces WHERE TotalPromptTokenCount = 9007199254740993 AND SpanCount = 3",
      );

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions.map((condition) => condition.expression)).toEqual([
        {
          kind: "call",
          name: "equals",
          arguments: [
            { kind: "column", name: "TotalPromptTokenCount" },
            { kind: "literal", value: "9007199254740993" },
          ],
        },
        {
          kind: "call",
          name: "equals",
          arguments: [
            { kind: "column", name: "SpanCount" },
            { kind: "literal", value: 3 },
          ],
        },
      ]);
    });
  });

  describe("when the statement joins two views", () => {
    /** @scenario "A statement reading more than one view is refused" */
    it("answers NOT_ONE_VIEW", () => {
      const description = describeStatement(
        "SELECT t.TraceId FROM traces AS t INNER JOIN spans AS s ON t.TenantId = s.TenantId AND t.TraceId = s.TraceId",
      );

      expect(issueCodes(description)).toContain("NOT_ONE_VIEW");
    });
  });

  describe("when the statement reads a table outside the catalogue", () => {
    /** @scenario "A table that is not a LangWatchQL view is refused by the policy" */
    it("answers the policy's own code", () => {
      const codes = issueCodes(describeStatement("SELECT name FROM system.tables"));

      expect(codes.length).toBeGreaterThan(0);
      expect(codes).not.toContain("NOT_ONE_VIEW");
    });
  });

  describe("when the statement is one an online evaluation's follow-up actions write", () => {
    // Kept in step with modules/automation/browser/src/model/follow-up-statement.ts.
    const statements = [
      "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
      "SELECT TraceId, Passed, Score, Label, Reason FROM evaluations " +
        "WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
      "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
        "WHERE EvaluatorId = 'monitor_1' AND Passed IS NOT NULL " +
        "AND ScheduledAt >= {dashboard_context_period_start:DateTime64}",
    ];

    /** @scenario "The statements an online evaluation's follow-up actions write are valid" */
    it.each(statements)("describes %s as valid", (statement) => {
      const description = describeStatement(statement);

      expect(issueCodes(description)).toEqual([]);
      expect(description.valid && description.view).toBe("evaluations");
    });
  });
});
