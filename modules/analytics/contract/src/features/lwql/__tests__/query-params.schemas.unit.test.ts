/**
 * The wire shape of a run's projects and sources: what each door accepts and refuses.
 * @see specs/lwql/query-params.feature
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { dashboardWidgetQuerySchema } from "../../dashboard-widget/dashboard-widget-definition.ts";
import {
  holdsAllWord,
  LWQL_ALL_STANDS_ALONE,
  LWQL_PROJECTS_SEND_ALL_OR_LIST,
  lwqlKeyStatementSchema,
  lwqlMemberProjectsRequestSchema,
} from "../analytics-lwql.schemas.ts";
import { lwqlQueryRequestSchema } from "../analytics-lwql.trpc.ts";
import { langWatchQLQueryResultSchema, TRACE_SOURCES } from "../analytics.lwql.ts";
import { LWQL_MAX_MEMBER_PROJECTS, LWQL_MAX_NAMED_PROJECTS } from "../langwatch-ql-limits.ts";
import { LangWatchQLReservedParameterSuppliedError } from "../langwatch-ql.errors.ts";

const SQL = "SELECT 1";
const issuesOf = (input: unknown) => {
  const parsed = lwqlKeyStatementSchema.safeParse(input);

  return parsed.success ? [] : parsed.error.issues.map(({ message }) => message);
};

describe("given the key door's body", () => {
  /** @scenario "QP12b A list longer than the tenant capability is refused" */
  it("refuses more projects than the capability allows, naming the maximum", () => {
    const projects = Array.from({ length: LWQL_MAX_NAMED_PROJECTS + 1 }, (_, index) => `p${index}`);

    expect(issuesOf({ sql: SQL, projects })).toEqual([`projects holds at most 10000 ids`]);
    expect(issuesOf({ sql: SQL, projects: projects.slice(0, LWQL_MAX_NAMED_PROJECTS) })).toEqual(
      [],
    );
  });

  /** @scenario "QP12c An empty list of projects is refused" */
  it("refuses an empty list, with the message that names the rule", () => {
    expect(issuesOf({ sql: SQL, projects: [] })).toEqual(["projects must hold at least one id"]);
  });

  /** @scenario "QP08 An unknown source is refused at every door" */
  it("refuses a source outside the known ones, at the key door and the card door", () => {
    expect(issuesOf({ sql: SQL, sources: ["bogus"] }).length).toBeGreaterThan(0);
    expect(lwqlQueryRequestSchema.validate({ projectId: "p", sql: SQL, sources: ["bogus"] })).toBe(
      false,
    );
    for (const source of TRACE_SOURCES) {
      expect(issuesOf({ sql: SQL, sources: [source] })).toEqual([]);
    }
  });

  /** @scenario "QP22 A request from SDK 2.0.0 runs with the same rows" */
  it("accepts the body SDK 2.0.0 sends, with projectId and no projects or sources", () => {
    const parsed = lwqlKeyStatementSchema.safeParse({
      sql: SQL,
      parameters: { a: 1 },
      projectId: "project-1",
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("projects");
    expect(parsed.data).not.toHaveProperty("sources");
  });

  /** @scenario "QP24 The OpenAPI document lists the added fields as optional" */
  it("takes projects and sources as optional fields", () => {
    expect(issuesOf({ sql: SQL })).toEqual([]);
    expect(lwqlKeyStatementSchema.shape.projects.isOptional()).toBe(true);
    expect(lwqlKeyStatementSchema.shape.sources.isOptional()).toBe(true);
  });
});

describe("given a result that carries params", () => {
  const RESULT = {
    columns: [],
    rows: [],
    statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
    diagnostics: [],
    followsTimeWindow: false,
    followsGranularity: false,
    params: { dashboard_context_projects: ["A"], days: 7, period: { start: "a", end: "b" } },
  };

  /** @scenario "QP18 tRPC, REST and MCP return equal params for the same run" */
  it("parses to the same params at the card door and the key door, which share one schema", () => {
    const card = langWatchQLQueryResultSchema.parse(RESULT);

    expect(card.params).toEqual(RESULT.params);
    expect(langWatchQLQueryResultSchema.validate({ ...RESULT, params: "all" })).toBe(false);
  });

  /** @scenario "QP22b A reader written before params parses a result that carries them" */
  it("is read by a reader that knows only the fields of 2.0.0, with the same rows", () => {
    const before = z.object({
      columns: z.array(z.object({ name: z.string(), type: z.string() })),
      rows: z.array(z.record(z.string(), z.unknown())),
      statistics: z.object({ rowsReturned: z.number() }),
    });
    const wire = JSON.parse(
      JSON.stringify({
        ...RESULT,
        columns: [{ name: "n", type: "UInt64" }],
        rows: [{ n: 3 }],
        diagnostics: [{ code: "SOURCES_IGNORED", message: "m" }],
      }),
    );

    expect(before.parse(wire).rows).toEqual([{ n: 3 }]);
    expect(before.parse(wire)).not.toHaveProperty("params");
  });
});

describe("given the member door's body", () => {
  /** @scenario "AC207c Project: a query stores at most as many projects as a member's list may hold" */
  it("refuses more projects than a member's list may hold, naming the maximum", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `p${index}`);
    const parse = (projects: string[]) =>
      lwqlQueryRequestSchema.safeParse({ projectId: "p", sql: SQL, projects });

    expect(parse(ids(LWQL_MAX_MEMBER_PROJECTS)).success).toBe(true);
    const refused = parse(ids(LWQL_MAX_MEMBER_PROJECTS + 1));
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toBe(
      `projects holds at most ${LWQL_MAX_MEMBER_PROJECTS} ids`,
    );
  });
});

describe("given a request that supplies a list name for itself", () => {
  it("tells the caller which request field to send", () => {
    const error = new LangWatchQLReservedParameterSuppliedError([
      "dashboard_context_projects",
      "dashboard_context_sources",
    ]);

    expect(error.message).toContain("the `projects` field and the `sources` field");
  });
});

describe("given a reserved name in the parameters", () => {
  /** @scenario "QP15 A caller cannot supply a reserved parameter in its own parameters" */
  it("passes it through whatever its value, so the reserved-name refusal answers", () => {
    const parse = (value: unknown) =>
      lwqlQueryRequestSchema.safeParse({
        projectId: "p",
        sql: SQL,
        parameters: { dashboard_context_sources: value },
      });

    expect(parse(["langy"]).success).toBe(true);
    expect(parse("langy").success).toBe(true);
  });

  it("still refuses a structured value under a name that is not reserved", () => {
    const refused = lwqlQueryRequestSchema.safeParse({
      projectId: "p",
      sql: SQL,
      parameters: { limit: [1] },
    });

    expect(refused.error?.issues[0]?.path).toEqual(["parameters", "limit"]);
  });
});

describe('given projects set to "all"', () => {
  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it("is accepted by the key door and the member door as the string", () => {
    expect(issuesOf({ sql: SQL, projects: "all" })).toEqual([]);
    expect(issuesOf({ sql: SQL, projects: " ALL " })).toEqual([]);
    for (const word of ["ALL", " all "]) {
      expect(lwqlKeyStatementSchema.parse({ sql: SQL, projects: word }).projects).toBe("all");
    }
    expect(lwqlQueryRequestSchema.validate({ projectId: "p", sql: SQL, projects: "all" })).toBe(
      true,
    );
  });

  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it("is normalized to the string at the member door too", () => {
    const body = lwqlQueryRequestSchema.parse({ projectId: "p", sql: SQL, projects: " ALL " });

    expect(body.projects).toBe("all");
    expect(lwqlMemberProjectsRequestSchema.parse(" ALL ")).toBe("all");
  });

  it("names what is accepted when projects is neither the word nor a list", () => {
    for (const projects of ["al", 5, {}, true]) {
      expect(issuesOf({ sql: SQL, projects })).toEqual([LWQL_PROJECTS_SEND_ALL_OR_LIST]);
      expect(lwqlMemberProjectsRequestSchema.safeParse(projects).error?.issues[0]?.message).toBe(
        LWQL_PROJECTS_SEND_ALL_OR_LIST,
      );
    }
  });

  it("is worded alike in the contract and the docs", () => {
    const docs = readFileSync(
      new URL("../../../../../../../docs/features/querying-your-data.mdx", import.meta.url),
      "utf8",
    );

    expect(docs).toContain(LWQL_ALL_STANDS_ALONE);
  });

  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it("is a list entry the schema leaves to the run, which refuses it; other strings fail here", () => {
    expect(issuesOf({ sql: SQL, projects: ["p", "ALL"] })).toEqual([]);
    expect(holdsAllWord(["p", " All "])).toBe(true);
    expect(holdsAllWord(["p", "q"])).toBe(false);
    expect(issuesOf({ sql: SQL, projects: "everything" })).not.toEqual([]);
  });

  /** @scenario "QP03i A widget write refuses the word all" */
  it("is refused in a widget query, saying the widget does not store it", () => {
    const refused = dashboardWidgetQuerySchema.safeParse({
      name: "main",
      sql: SQL,
      projects: "all",
    });

    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toBe(
      'projects holds project ids; "all" is not stored in a widget',
    );
  });
});

describe("given a caller that sends the service-only time-bound exemption", () => {
  const window = { start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" };
  const body = {
    sql: "SELECT count() AS n FROM traces",
    timeWindow: window,
    timeBoundExemption: { reason: "let me read everything" },
  };
  const doors = [
    ["the key door", lwqlKeyStatementSchema],
    ["the workbench and widget door", lwqlQueryRequestSchema],
  ] as const;

  /** @scenario "Internal statements with no period run through a named exemption" */
  it.each(doors)("%s drops it, so no transport can carry it", (_door, schema) => {
    const parsed = schema.parse({ ...body, projectId: "project-1" });

    expect("timeBoundExemption" in parsed).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain("let me read everything");
  });

  /** @scenario "Internal statements with no period run through a named exemption" */
  it.each(doors)("%s refuses a window that tries to say it is not required", (_door, schema) => {
    const parsed = schema.safeParse({
      ...body,
      projectId: "project-1",
      timeWindow: { ...window, required: false },
    });

    expect(parsed.success).toBe(false);
  });
});
