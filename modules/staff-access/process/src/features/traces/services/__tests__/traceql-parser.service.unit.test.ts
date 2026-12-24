/** @see modules/staff-access/specs/staff-access-functions-traces.feature */
import { StaffTraceQueryRefusedError } from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

import { traceQlOf } from "../../rules/traceql-query.rules.ts";
import { TraceQlParserService } from "../traceql-parser.service.ts";

const parsed = (query: string) => TraceQlParserService.create({ query }).parse();

const sent = (query: string, condition?: string) => traceQlOf({ query: parsed(query), condition });

function refusalOf(query: string): { reason: string; position: number } {
  try {
    parsed(query);
  } catch (error) {
    if (error instanceof StaffTraceQueryRefusedError) {
      return error.meta as { reason: string; position: number };
    }
    throw error;
  }
  throw new Error(`not refused: ${query}`);
}

describe("reading TraceQL", () => {
  /** @scenario "A TraceQL query is read and sent in one canonical form" */
  it.each([
    ["{}", "{ }"],
    ["{ /* } */ duration>100ms // { \n }", "{ (duration > 100ms) }"],
    [
      "{ resource.service.name = `langwatch-app` && (status=error || (.http.status_code >= 500)) }",
      '{ (resource.service.name = "langwatch-app" && (status = error || (span.http.status_code >= 500))) }',
    ],
    [
      '{ span."langwatch.error.code" = "staff_function_b\\u0061d_input" }',
      '{ (span.langwatch.error.code = "staff_function_bad_input") }',
    ],
    ["{ .error.type != nil }", "{ (span.error.type != nil) }"],
    [
      "({status = error} >> {duration > 1.5s}) && { true } | count() > 2 | avg(duration) > 1s",
      "( { (status = error) } >> { (duration > 1.5s) } ) && { (true) } | count() > 2 | avg(duration) > 1s",
    ],
    ["{} !>> {} | {status=ok} | coalesce()", "{ } !>> { } | { (status = ok) } | coalesce()"],
    [
      "{} | by(name) | select(status, .http.route)",
      "{ } | by(name) | select(status, span.http.route)",
    ],
    [
      "{} | quantile_over_time(duration, 0.95, 0.5) by (resource.service.name) | topk(5)",
      "{ } | quantile_over_time(duration, 0.95, 0.5) by(resource.service.name) | topk(5)",
    ],
    ["{} | rate()", "{ } | rate()"],
  ])("sends %j in its one form", (query, canonical) => {
    expect(sent(query)).toBe(canonical);
  });

  /** @scenario "A query the reader cannot tokenize is refused with its position" */
  it.each([
    ['{ name = "boot }', 10],
    ["{ name = `boot }", 10],
    ['{ name = "bo\not" }', 10],
    ['{ name = "bo\\xot" }', 13],
    ['{ name = "\u0000" }', 10],
    ['{ name = "\ud800" }', 10],
    ["{ /* boot }", 3],
    ["{ name = 'boot' }", 10],
    ["{ status = error", 17],
    ["{ status = error } }", 20],
    ["{ {} }", 3],
    ["status = error", 1],
    ["{ duration > 5parsecs }", 14],
    ['{ span.http-route = "x" }', 12],
    ['{ span."a b" = "x" }', 8],
    ["{ status\u00a0= error }", 9],
    ["", 1],
    ["{ } & { }", 5],
    ["{ } |", 6],
    ["{ (((((((((((((((((((((true))))))))))))))))))))) }", 23],
  ])("refuses %j at %i", (query, position) => {
    expect(refusalOf(query).position).toBe(position);
  });

  /** @scenario "A query that names a field outside the allowlist is refused by name" */
  it.each([
    ['{ statusMessage = "x" }', "statusMessage"],
    ['{ span:statusMessage = "x" }', "span:statusMessage"],
    ['{ event.exception.message = "x" }', "event.exception.message"],
    ['{ event:name = "x" }', "event:name"],
    ['{ span.url.path = "/acme" }', "span.url.path"],
    ['{ rootName = "x" }', "rootName"],
    ["{ trace:duration > 1s }", "trace:duration"],
    ['{ parent.organization.id = "x" }', "parent.organization.id"],
    ["{} | select(span.url.path)", "span.url.path"],
    ["{} | by(span.user.id)", "span.user.id"],
    ["{} | rate() by (span.url.full)", "span.url.full"],
    ["{} | max_over_time(span.secret)", "span.secret"],
    ["{} | avg(span.secret) > 1", "span.secret"],
  ])("refuses %j naming %s", (query, field) => {
    expect(refusalOf(query).reason).toBe(`the field "${field}" is not answered`);
  });

  /** @scenario "An unscoped or quoted field goes through the same check" */
  it.each([
    ['{ .url.path = "x" }', ".url.path"],
    ['{ span."url.path" = "x" }', "span.url.path"],
    ['{ ."statusMessage" = "x" }', ".statusMessage"],
    ['{ resource."host.name" = "x" }', "resource.host.name"],
  ])("refuses %j naming %s", (query, field) => {
    expect(refusalOf(query).reason).toBe(`the field "${field}" is not answered`);
  });

  /** @scenario "A regular expression or an ordering over stored text is refused" */
  it.each([
    '{ name =~ "boot.*" }',
    '{ name !~ "boot.*" }',
    '{ name > "a" }',
    '{ span.http.route =~ "/api/.*" }',
    '{ span.error.type =~ "a.*" }',
    '{ span.organization.id >= "a" }',
    "{ status > ok }",
    "{ status =~ ok }",
    '{ duration =~ "1s" }',
    "{ duration > 5 }",
    '{ duration > "1s" }',
    "{ span.http.status_code = 1s }",
    "{ status = unknown }",
    "{ name = boot }",
    "{ name = span.error.type }",
    "{ name }",
  ])("refuses %s", (query) => {
    expect(refusalOf(query).reason).not.toBe("");
  });

  /** @scenario "A pattern over the service name is sent as the services it names" */
  it.each([
    [
      '{ .service.name =~ "langwatch-service-nlp.*" }',
      '{ ((resource.service.name = "langwatch-service-nlp" || resource.service.name = "langwatch-service-nlpgo")) }',
    ],
    [
      '{ .service.name !~ "langwatch-api|langwatch-app" }',
      '{ ((resource.service.name != "langwatch-api" && resource.service.name != "langwatch-app")) }',
    ],
    ['{ .service.name =~ "acme.*" }', "{ (false) }"],
    ['{ .service.name !~ "acme.*" }', "{ (true) }"],
  ])("sends %j as equalities", (query, canonical) => {
    expect(sent(query)).toBe(canonical);
  });

  it.each(["(a+)+$", "[a-z]*", "a{2}", "\\\\w", ".*.*.*.*", "langwatch-app\\n"])(
    "refuses the pattern %s",
    (pattern) => {
      expect(refusalOf(`{ .service.name =~ "${pattern}" }`).reason).toContain("a pattern holds");
    },
  );

  /** @scenario "A text in a query must be one its field can answer" */
  it.each([
    '{ span.error.type = "AcmeSecretPlanError" }',
    '{ span.langwatch.error.code != "acme" }',
    '{ .organization.id = "olivia@acme.test" }',
    '{ .langwatch.navigation.type = "acme" }',
    '{ .langwatch.boot.outcome = "acme" }',
    '{ .service.name = "acme" }',
    '{ trace:id = "acme" }',
    '{ name = "trpc.acmeplan.secret" }',
  ])("refuses %s", (query) => {
    expect(refusalOf(query).reason).toContain("a value it can answer");
  });

  it("names the ids a query compares with", () => {
    const query = '{ .tenant.id = "project_acme" } || { .organization.id != "org_acme" && true }';

    expect(parsed(query).ids).toEqual(["project_acme", "org_acme"]);
  });

  it.each([
    ["{ !(true) }", "opposite comparison"],
    ["{ name != nil }", "never nil"],
    ["{} | rate() | topk(5) | bottomk(2)", "ends here"],
    ["{} | rate() | topk(1.5)", "a whole number"],
    ["{} | rate() | topk(0)", "above 0"],
    ["{} | rate() | bottomk(0)", "above 0"],
    ["{} | quantile_over_time(duration, 2)", "from 0 to 1"],
    ["{} | quantile_over_time(duration, 0.5, 1.5)", "from 0 to 1"],
    ["{} | quantile_over_time(duration)", ", was expected"],
    ['{} | count() ">" 2', "compared with a number"],
    ["{} | sum_over_time(span.http.status_code)", "sum_over_time takes duration"],
    ["{ .error.type = nil }", "nil follows != only"],
    ["{ .error.type =~ nil }", "nil follows != only"],
    ["{} | by(trace:id)", "not grouped by"],
    ["{} | max(.http.status_code) > 5", "not aggregated"],
    ["{} | count() > 1 && {}", "was expected"],
  ])("refuses %j, which the store does not take", (query, reason) => {
    expect(refusalOf(query).reason).toContain(reason);
  });

  /** @scenario "A span name in a query must be a route pattern or a known operation" */
  it("takes a known name or route and refuses any other text", () => {
    expect(sent('{ name = "navigation /:project/messages/:trace" }')).toContain("/:trace");
    expect(sent('{ name != "clickhouse.query" && .http.route = "/:project/traces" }')).toContain(
      "clickhouse.query",
    );
    expect(refusalOf('{ name = "olivia@acme.test" }').reason).toContain("it can answer");
    expect(refusalOf('{ name = "GET /api/dataset/acme-secret" }').reason).toContain(
      "it can answer",
    );
    expect(refusalOf('{ .http.route = "/acme-secret/traces" }').reason).toContain("it can answer");
  });

  /** @scenario "Hints and stages the reader does not know are refused" */
  it.each([
    ["{} with (most_recent=true)", "hints"],
    ["{} | rate() with (exemplars=true)", "hints"],
    ["{} | compare({status=error})", "compare"],
    ["{} | explode()", "explode"],
    ["{} | rate() | rate()", "ends here"],
    ["{} | rate() | {}", "ends with its metric"],
    ["{} | topk(5)", "topk"],
    ["({} | count()) > ({} | count())", ""],
  ])("refuses %j", (query, reason) => {
    expect(refusalOf(query).reason).toContain(reason);
  });

  it("refuses more selectors than one query may hold", () => {
    expect(refusalOf(Array.from({ length: 11 }, () => "{}").join(" && ")).reason).toContain("10");
  });

  /** @scenario "Every selector carries the organization's condition" */
  it.each([
    ["{}", "{ (OWN) }"],
    ["{ status = error || true }", "{ (status = error || true) && (OWN) }"],
    ["{} >> {} | {}", "{ (OWN) } >> { (OWN) } | { (OWN) }"],
    [
      "({ true } ~ ({} || {})) !> {}",
      "( { (true) && (OWN) } ~ ( { (OWN) } || { (OWN) } ) ) !> { (OWN) }",
    ],
  ])("rewrites %j", (query, rewritten) => {
    expect(sent(query, "OWN")).toBe(rewritten);
  });
});
