/**
 * @vitest-environment node
 * Hostile statements, read in time that grows with their length.
 * @see modules/monitor/specs/online-evaluation-long-statements.feature
 */
import { describe, expect, it } from "vitest";

import {
  canHoldQueryResult,
  detectViewItem,
  expressionOf,
  isStarterCode,
  parseConditionWords,
  withCodeInputs,
} from "../draft/index.ts";
import { readsConversationsView } from "../monitor-conversation-query.ts";
import {
  countMonitorFilterNodes,
  deriveMonitorVariableSource,
} from "../monitor-query-vocabulary.ts";
import { statementPartsOf } from "../monitor-statement-parts.ts";

/** The most characters a stored query holds. */
const QUERY_LENGTH = 20_000;
/** Long enough that reading each stretch again for every opener takes many seconds. */
const LONG = 200_000;
const AT_ONCE_MS = 1_000;

function msOf(read: () => unknown): number {
  const start = performance.now();
  read();
  return performance.now() - start;
}

const filled = ({
  start = "",
  unit,
  end = "",
  length = LONG,
}: Record<"unit", string> & Partial<{ start: string; end: string; length: number }>) =>
  start + unit.repeat(Math.ceil(length / unit.length)) + end;

const LAST_TRACE = "TraceId IN (SELECT TraceId FROM traces WHERE";
const PAID = "Attributes['metadata.plan'] = 'paid'";
const custom = (text: string) => ({ kind: "custom" as const, text });

describe("given a statement of any shape and length", () => {
  /** @scenario "A condition on a conversation's last trace with a long run of spaces is read at once" */
  it.each([
    { start: `${LAST_TRACE} `, unit: "\t", end: "x" },
    { start: `${LAST_TRACE} `, unit: "\t", end: ")" },
    { start: `${LAST_TRACE} a`, unit: "\t", end: "x" },
    { start: `${LAST_TRACE} `, unit: "\t", end: `${PAID})` },
    { start: `${LAST_TRACE} ${PAID}`, unit: " ", end: ")" },
    { start: "Attributes['metadata.plan']", unit: " ", end: "x" },
    { start: "TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'x'", unit: "\t", end: "x" },
    { start: "TraceId IN (SELECT TraceId FROM evaluations WHERE", unit: "\t", end: "x" },
    { start: "TraceName = '", unit: String.raw`\'`, end: "" },
  ])("reads $start...$end with a long run in it", (shape) => {
    const text = filled({ ...shape, length: QUERY_LENGTH });
    expect(msOf(() => parseConditionWords(custom(text)))).toBeLessThan(AT_ONCE_MS);
  });

  /** @scenario "A statement full of comments and quotes that never close is read at once" */
  it.each([
    { unit: "a/*" },
    { start: "'", unit: String.raw`\'` },
    { start: "'a''", unit: String.raw`\'` },
    { start: "'", unit: `${String.raw`\'`}--\n` },
    { unit: "'" },
    { unit: '"`' },
    { unit: "-" },
  ])("reads $start$unit repeated", (shape) => {
    const statement = filled(shape);
    expect(msOf(() => detectViewItem(statement))).toBeLessThan(AT_ONCE_MS);
    expect(msOf(() => readsConversationsView(statement))).toBeLessThan(AT_ONCE_MS);
  });

  /** @scenario "Code whose entry line never ends is read at once" */
  it.each([
    { unit: "def __call__(" },
    { unit: "\t" },
    { unit: "\n\t" },
    { start: "async", unit: " " },
    { start: "def __call__(", unit: ")" },
    { start: "def __call__(", unit: ")->" },
    { start: "def __call__(", unit: ")->\t\n" },
    { start: "def __call__()->", unit: "\t" },
    { start: "def __call__()", unit: "\t" },
  ])("reads $start and $unit repeated", (shape) => {
    const code = filled(shape);
    expect(msOf(() => withCodeInputs(code, ["output"]))).toBeLessThan(AT_ONCE_MS);
    expect(withCodeInputs(code, ["output"])).toBe(code);
    expect(msOf(() => isStarterCode(code))).toBeLessThan(AT_ONCE_MS);
  });

  /** @scenario "A selection and a literal with long runs are read at once" */
  it("reads aliases, literals and brackets", () => {
    const spaced = filled({ start: "CapturedInput", unit: "\t", end: "x y" });
    const unclosed = filled({ start: "llm_readable_trace('", unit: String.raw`\'` });
    const filter = filled({ start: '"', unit: String.raw`\"` });
    const reads = [
      () => expressionOf({ text: spaced, name: "input" }),
      () => deriveMonitorVariableSource({ text: spaced, appFunction: null }),
      () => canHoldQueryResult(unclosed),
      () => countMonitorFilterNodes(filter),
    ];
    for (const read of reads) expect(msOf(read)).toBeLessThan(AT_ONCE_MS);
  });
});

describe("given what a statement means", () => {
  /** @scenario "Comments, literals and quoted names are read as ClickHouse reads them" */
  it.each([
    { statement: "a -- it's\nb 'c'", parts: ["-- it's", "'c'"] },
    { statement: "a # it's\nb", parts: ["# it's"] },
    { statement: "/* 'a */ '/* b' /*/ c", parts: ["/* 'a */", "'/* b'"] },
    {
      statement: String.raw`'a''b' 'c\'d' 'e\\'`,
      parts: ["'a''b'", String.raw`'c\'d'`, String.raw`'e\\'`],
    },
    { statement: '"a""b" `c``d`', parts: ['"a""b"', "`c``d`"] },
    { statement: "a 'b -- c", parts: ["-- c"] },
    { statement: "'a'' b", parts: ["'a'"] },
  ])("reads the parts of $statement", ({ statement, parts }) => {
    const read = statementPartsOf({ statement, readsHashComments: true });
    expect(read.map(({ text }) => text)).toEqual(parts);
    for (const { text, at } of read) expect(statement.startsWith(text, at)).toBe(true);
  });

  /** @scenario "Comments, literals and quoted names are read as ClickHouse reads them" */
  it("finds the view behind comments and quotes", () => {
    const hidden = "SELECT 1 -- from conversations\nFROM traces WHERE a = 'from conversations'";
    expect(detectViewItem(hidden)).toBe("trace");
    expect(detectViewItem("SELECT 1 /* it's */ FROM conversations")).toBe("conversation");
    expect(readsConversationsView("SELECT `a (` FROM conversations")).toBe(true);
  });

  /** @scenario "A condition on a conversation's last trace reads as words with any spacing on one line" */
  it("reads the last trace's condition on one line only", () => {
    const words = { field: "conversation_metadata", key: "plan", op: "=", value: "paid" };
    expect(parseConditionWords(custom(`${LAST_TRACE} ${PAID})`))).toEqual(words);
    expect(parseConditionWords(custom(`${LAST_TRACE}\n\t ${PAID} \n)`))).toEqual(words);
    expect(
      parseConditionWords(custom(`${LAST_TRACE} Attributes['metadata.plan'] =\n'paid')`)),
    ).toBeUndefined();
  });

  /** @scenario "The entry line of the code keeps its return type" */
  it.each([
    ["def __call__(self, a: str):\n  pass", "def __call__(self, x: str = None):\n  pass"],
    [
      "def __call__(self) -> dict[str, int]:",
      "def __call__(self, x: str = None) -> dict[str, int]:",
    ],
    ["def __call__(self, a=f()) ->\n  dict:", "def __call__(self, x: str = None) ->\n  dict:"],
    ["def __call__(self)-> :", "def __call__(self, x: str = None)-> :"],
    ["def __call__(a):\ndef __call__(b):", "def __call__(self, x: str = None):\ndef __call__(b):"],
    ["def __call__(self) :", "def __call__(self) :"],
    [
      "# def __call__(a): the entry\n  def __call__(a):",
      "# def __call__(a): the entry\n  def __call__(self, x: str = None):",
    ],
    ["  async def __call__(a):", "  async def __call__(self, x: str = None):"],
    [
      "# \f def __call__(a): the entry\n\f  def __call__(a):",
      "# \f def __call__(a): the entry\n\f  def __call__(self, x: str = None):",
    ],
    ["def __call__(self)->:", "def __call__(self)->:"],
  ])("rewrites %j", (code, written) => {
    expect(withCodeInputs(code, ["x"])).toBe(written);
  });
});
