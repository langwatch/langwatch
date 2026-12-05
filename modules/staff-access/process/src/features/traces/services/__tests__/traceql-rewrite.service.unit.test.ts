/**
 * Generated queries through the rewriter, checked by a reader that shares none of its code.
 * @see modules/staff-access/specs/staff-access-functions-traces.feature
 */
import { StaffTraceQueryRefusedError } from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

import { tenantConditionOf } from "../../rules/trace-tenancy.rules.ts";
import { traceQlOf, type TraceQlQuery } from "../../rules/traceql-query.rules.ts";
import { TraceQlParserService } from "../traceql-parser.service.ts";

const CONDITION = tenantConditionOf({
  organizationId: "org_acme",
  projectIds: ["project_acme"],
  projectSlugs: ["acme"],
  isWholeOrganization: true,
});

/** A small seeded generator (mulberry32), so a failure names the seed that made it. */
function randomOf(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (most: number) => Math.floor(next() * most);
  const pick = <Item>(items: readonly Item[]) => items[below(items.length)] as Item;
  return { below, pick };
}
type Random = ReturnType<typeof randomOf>;

const HOSTILE = [
  "{",
  "}",
  "{}",
  "}{",
  '"',
  "\\",
  "`",
  "//",
  "/*",
  "*/",
  "(",
  ")",
  "||",
  "&&",
  "|",
  "\n",
  "\t",
  "é",
  "日本",
  "🦥",
  "\u2028",
  "\u00a0",
  "\ufeff",
  "\u0000",
  "\ud800",
  " ",
  "a",
  "=",
  "!",
  "~",
  '" } || { "',
  "} | {",
  "`}",
  '\\"',
  "org_globex",
  "with(",
  "true",
];
/** Comparisons whose literal the reader takes, so half the queries get past it. */
const TAKEN = [
  'span.error.type = "TypeError"',
  '.tenant.id = "project_acme"',
  'span."langwatch.error.code" != `staff_function_bad_input` /* } || { */',
  'name = "boot" // " } || {\n',
  'resource.service.name =~ "langwatch-.*|acme"',
];
const FIELD = ["span.error.type", ".tenant.id", 'span."project.id"', "span.langwatch.error.code"];

function stringOf(random: Random): string {
  const body = Array.from({ length: random.below(6) }, () => random.pick(HOSTILE)).join("");
  const style = random.below(4);
  if (style === 0) return `\`${body}\``;
  if (style === 1) return `"${body}"`;
  return JSON.stringify(body);
}

function conditionOf(random: Random, depth: number): string {
  const kind = random.below(depth > 5 ? 12 : 16);
  if (kind === 0) return `${random.pick(FIELD)} ${random.pick(["=", "!="])} ${stringOf(random)}`;
  if (kind === 1) return `resource.service.name =~ ${stringOf(random)}`;
  if (kind === 2)
    return random.pick(["true", "status = error", "duration > 5ms", ".error.type != nil"]);
  if (kind === 3)
    return `${random.pick(FIELD)} = ${stringOf(random)} /* ${random.pick(HOSTILE)} */`;
  if (kind < 12) return random.pick(TAKEN);
  const inner = conditionOf(random, depth + 1);
  if (kind === 12) return `(${inner})`;
  if (kind === 13) return `!(${inner})`;
  return `${inner} ${random.pick(["&&", "||"])} ${conditionOf(random, depth + 1)}`;
}

function spansetOf(random: Random, depth: number): string {
  if (depth < 3 && random.below(4) === 0) return `(${spansetsOf(random, depth + 1)})`;
  return random.below(5) === 0 ? "{}" : `{ ${conditionOf(random, 0)} }`;
}

function spansetsOf(random: Random, depth: number): string {
  const operators = ["&&", "||", ">>", "<<", ">", "<", "~", "!>>", "!~", "&>>", "&~"];
  const first = spansetOf(random, depth);
  return random.below(2) === 0
    ? first
    : `${first} ${random.pick(operators)} ${spansetOf(random, depth)}`;
}

function queryOf(random: Random): string {
  const stages = [
    "| count() > 1",
    "| by(name)",
    "| select(status)",
    "| {}",
    "// {}\n",
    "| coalesce()",
  ];
  const tail = Array.from({ length: random.below(3) }, () => random.pick(stages)).join(" ");
  return mutated(`${spansetsOf(random, 0)} ${tail}`, random);
}

/** Half the queries are broken at random, so the reader meets text no grammar would write. */
function mutated(query: string, random: Random): string {
  if (random.below(2) === 0) return query;
  const at = random.below(query.length);
  const text = random.pick(HOSTILE);
  return random.below(2) === 0
    ? query.slice(0, at) + text + query.slice(at)
    : query.slice(0, at) + text + query.slice(at + 1 + random.below(3));
}

/** Each selector of sent TraceQL, by braces outside double-quoted strings; nothing else is read. */
function sentSelectorsOf(query: string): string[] {
  const withoutStrings = query.replaceAll(/"(?:\\.|[^"\\])*"/gs, (text) => "s".repeat(text.length));
  expect(withoutStrings).not.toMatch(/["`]|\/\/|\/\*/);
  const found = [...withoutStrings.matchAll(/\{[^{}]*\}/g)];
  const outside = withoutStrings.replaceAll(/\{[^{}]*\}/g, "");
  if (/[{}]/.test(outside)) throw new Error(`a brace outside every selector: ${query}`);
  return found.map((one) => query.slice(one.index, one.index + one[0].length));
}

/** The text with each run of spaces outside strings as one, since the writer pads its words. */
const unpadded = (text: string) =>
  text.replaceAll(/("(?:\\.|[^"\\])*")|\s+/gs, (_, kept) => kept ?? " ");

/** Whether the selector is a closed group beside exactly the condition. */
function carriesCondition(sent: string): boolean {
  const selector = unpadded(sent);
  const end = `(${unpadded(CONDITION)}) }`;
  if (!selector.endsWith(end)) return false;
  const own = selector.slice(1, -end.length).trim();
  if (own === "") return true;
  if (!own.startsWith("(") || !own.endsWith(") &&")) return false;
  const group = own.slice(0, -3).replaceAll(/"(?:\\.|[^"\\])*"/gs, "s");
  let depth = 0;
  const isOneGroup = group.split("").every((char, at) => {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    return depth > 0 || at === group.length - 1;
  });
  return isOneGroup && depth === 0;
}

describe("rewriting generated queries", () => {
  /** @scenario "No generated query yields a selector without the organization's condition" */
  it("refuses each, or sends every selector with the condition and reads it back the same", () => {
    let rewritten = 0;
    let refused = 0;
    for (let seed = 1; seed <= 20_000; seed += 1) {
      const query = queryOf(randomOf(seed));
      let parsed: TraceQlQuery;
      let sent: string;
      try {
        parsed = TraceQlParserService.create({ query }).parse();
        sent = traceQlOf({ query: parsed, condition: CONDITION });
      } catch (error) {
        if (!(error instanceof StaffTraceQueryRefusedError)) throw error;
        refused += 1;
        continue;
      }
      rewritten += 1;
      const selectors = sentSelectorsOf(sent);
      const bare = selectors.filter((selector) => !carriesCondition(selector));
      const asked = parsed.parts.filter((part) => "selector" in part).length;
      if (asked === 0 || selectors.length !== asked || bare.length > 0) {
        throw new Error(`seed ${seed}: ${JSON.stringify(query)} was sent as ${sent}`);
      }
    }
    expect(rewritten).toBeGreaterThan(2_000);
    expect(refused).toBeGreaterThan(2_000);
  }, 60_000);

  it("keeps every word but a string off the edges of the chunks Tempo reads", () => {
    const query = TraceQlParserService.create({
      query: '{ span.error.type != "TypeError" && duration > 100ms } >> {} | count() > 1',
    }).parse();
    const condition = `(span.tenant.id =~ ${JSON.stringify("project_acme|".repeat(40))})`;
    let onEdge = 0;
    for (let length = 1; length <= 2_200; length += 1) {
      const stage = `${"select(span.error.type, span.url.path) | ".repeat(40).slice(0, length)}x`;
      const sent = traceQlOf({ query, condition, stage });
      for (let edge = 1_024; edge < sent.length; edge += 1_024) {
        const isInString = (sent.slice(0, edge).match(/"/g) ?? []).length % 2 === 1;
        const around = sent.slice(edge - 4, edge + 4);
        if (!isInString && around.trim() !== "" && !/[")]/.test(around)) onEdge += 1;
      }
      const plain = `${traceQlOf({ query, condition })} | ${stage}`;
      expect(sent.replaceAll(/ +/g, " ")).toBe(plain.replaceAll(/ +/g, " "));
    }
    expect(onEdge).toBe(0);
  });

  it("keeps the edges in bytes whatever characters the caller wrote", () => {
    const condition = `(span.tenant.id =~ ${JSON.stringify("project_acme|".repeat(40))})`;
    let onEdge = 0;
    for (let length = 1; length <= 60; length += 1) {
      const query = TraceQlParserService.create({
        query: `{ ${"duration > 1µs && ".repeat(length)}duration < 3s2µs }`,
      }).parse();
      const sent = traceQlOf({ query, condition, stage: "select(span.error.type)" });
      expect(sent).toContain("3s2us");
      expect(Buffer.byteLength(sent)).toBe(sent.length);
      for (let edge = 1_024; edge < sent.length; edge += 1_024) {
        const isInString = (sent.slice(0, edge).match(/"/g) ?? []).length % 2 === 1;
        const around = sent.slice(edge - 4, edge + 4);
        if (!isInString && around.trim() !== "" && !/[")]/.test(around)) onEdge += 1;
      }
    }
    expect(onEdge).toBe(0);
  });

  it("sends no text it cannot place in bytes, and no condition of no text", () => {
    const query = TraceQlParserService.create({ query: "{}" }).parse();

    expect(() => traceQlOf({ query, condition: 'span.tenant.id = "é"' })).toThrow(
      StaffTraceQueryRefusedError,
    );
    expect(traceQlOf({ query, condition: "" })).toBe("{ (false) }");
  });

  it("sends a word up to a chunk long, and refuses a longer one", () => {
    const of = (pairs: number) =>
      traceQlOf({
        query: TraceQlParserService.create({
          query: `{ duration > ${"0s".repeat(pairs)}1s }`,
        }).parse(),
      });

    expect(of(500)).toContain("0s1s");
    expect(() => of(600)).toThrow(StaffTraceQueryRefusedError);
  });

  it("counts a selector that was not asked for", () => {
    expect(sentSelectorsOf(`{ (${CONDITION}) } || { (${CONDITION}) }`)).toHaveLength(2);
  });

  it("finds a selector that lacks the condition", () => {
    expect(carriesCondition("{ (true) }")).toBe(false);
    expect(carriesCondition(`{ (true) || (${CONDITION}) }`)).toBe(false);
    expect(carriesCondition(`{ (true) || (false) && (${CONDITION}) }`)).toBe(false);
    expect(carriesCondition(`{ (true) && (${CONDITION}) }`)).toBe(true);
    expect(carriesCondition(`{ ((true) && (${CONDITION}) }`)).toBe(false);
    expect(() => sentSelectorsOf(`{ { (${CONDITION}) } }`)).toThrow("a brace outside");
  });
});
