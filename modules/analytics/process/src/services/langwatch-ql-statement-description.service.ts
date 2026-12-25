/**
 * Judges a stored statement the way the project's own jobs run it, then describes it for the
 * module storing it. A refusal is an answer, never a throw. ADR-235.
 */
import {
  findLangWatchQLMissingGates,
  type LangWatchQLAcceptedStatement,
  type LangWatchQLStatementDescription,
  type LangWatchQLStatementIssue,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";

import { clickHouseSqlParser, type LangWatchQLParser } from "../rules/langwatch-ql-parser.rules.ts";
import { describeAcceptedStatement } from "../rules/langwatch-ql-statement-description.rules.ts";
import { pickLwqlViewByName } from "../rules/lwql-view-catalog.rules.ts";

/** A window the period parameters bind to, so a statement written over a period judges. */
const NOMINAL_WINDOW: LangWatchQLTimeWindow = {
  start: "2026-01-01T00:00:00.000Z",
  end: "2026-01-02T00:00:00.000Z",
};

type Validate = (input: {
  sql: string;
  timeWindow: LangWatchQLTimeWindow;
}) => LangWatchQLAcceptedStatement;

function violationsOf(error: HandledError): LangWatchQLStatementIssue[] {
  const violations = error.meta?.violations;
  if (!Array.isArray(violations) || violations.length === 0) {
    return [{ code: error.code, message: error.message }];
  }
  return violations.map((violation: { code?: unknown; message?: unknown; at?: unknown }) => {
    const missingGates = findLangWatchQLMissingGates([violation]);
    return {
      code: typeof violation.code === "string" ? violation.code : error.code,
      message: typeof violation.message === "string" ? violation.message : error.message,
      ...(isPosition(violation.at) ? { at: violation.at } : {}),
      ...(missingGates.length > 0 ? { missingGates: [...missingGates] } : {}),
    };
  });
}

function isPosition(value: unknown): value is { line: number; column: number } {
  if (typeof value !== "object" || value === null) return false;
  const { line, column } = value as { line?: unknown; column?: unknown };
  return typeof line === "number" && typeof column === "number";
}

/** A refusal the statement caused, not the platform: a LangWatchQL code below 500. */
function isStatementRefusal(error: unknown): error is HandledError {
  return HandledError.isHandled(error) && error.code.startsWith("lwql_") && error.httpStatus < 500;
}

export class LangWatchQLStatementDescriptionService {
  static create({
    parser = clickHouseSqlParser,
  }: { parser?: LangWatchQLParser } = {}): LangWatchQLStatementDescriptionService {
    return new LangWatchQLStatementDescriptionService(parser);
  }

  private constructor(private readonly parser: LangWatchQLParser) {}

  describe({
    sql,
    validate,
  }: {
    sql: string;
    validate: Validate;
  }): LangWatchQLStatementDescription {
    let accepted: LangWatchQLAcceptedStatement;
    try {
      accepted = validate({ sql, timeWindow: NOMINAL_WINDOW });
    } catch (error) {
      if (isStatementRefusal(error)) return { valid: false, issues: violationsOf(error) };
      throw error;
    }
    const parsed = this.parser.parse(sql);
    const [statement] = parsed.ok ? parsed.statements : [];
    if (statement === undefined) {
      return {
        valid: false,
        issues: [{ code: "PARSE_FAILED", message: "This is not valid SQL." }],
      };
    }
    const parts = describeAcceptedStatement({
      sql,
      statement,
      columnsOf: (view) => pickLwqlViewByName(view)?.columns.map((column) => column.name),
      appFunctionByAlias: new Map(
        accepted.appFunctions.map((call) => [call.column, call.function]),
      ),
    });
    if (!parts.ok) return { valid: false, issues: parts.issues };
    return {
      valid: true,
      view: parts.view,
      conditions: parts.conditions,
      selections: parts.selections,
      parameters: accepted.parameters.map(({ name, type }) => ({ name, type })),
      hasLimit: parts.hasLimit,
      ...(parts.groupBy.length > 0 ? { groupBy: parts.groupBy } : {}),
      ...(parts.afterWhere.length > 0 ? { afterWhere: parts.afterWhere } : {}),
    };
  }
}
