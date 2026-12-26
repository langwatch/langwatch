/**
 * The exact match program (EXACT_MATCH_CODE in the evaluator contract) in TypeScript, step by
 * step, details included. A test judges the same pairs with both (ADR-287).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  lettersAndDigitsOf,
  type NumberReading,
  pythonFloatOf,
  pythonStrip,
} from "./evaluator-python-text.rules.ts";

export type ExactMatchSettings = Readonly<{
  case_sensitive: boolean;
  trim_whitespace: boolean;
  remove_punctuation: boolean;
}>;

/** The verdict, or a pair only the program answers as Python does. */
export type ExactMatchAnswer =
  | Readonly<{
      kind: "answered";
      answer: Readonly<{ passed: boolean; score: number; details: string }>;
    }>
  | Readonly<{ kind: "left_to_program" }>;

/** Python refuses JSON nested about 1,000 deep, so a deeper text is left to the program. */
const MAX_DEPTH = 900;
/** JavaScript rounds a whole number this long, and Python does not. */
const LONG_DIGITS = /\d{16}/;
const WHOLE_NUMBER = /^-?\d+$/;
/** Python refuses to read a longer whole number. */
const MAX_WHOLE_DIGITS = 4300;

type Normalise = (text: string) => string;
type JsonReading = Readonly<{ kind: "json"; value: unknown }> | Readonly<{ kind: "not_json" }>;
const NOT_JSON: JsonReading = { kind: "not_json" };

function normaliserOf(settings: ExactMatchSettings): Normalise {
  return (text) => {
    let read = text;
    if (settings.trim_whitespace) read = pythonStrip(read);
    if (settings.remove_punctuation) read = lettersAndDigitsOf(read);
    return settings.case_sensitive ? read : read.toLowerCase();
  };
}

/** A whole number as written, so two that differ past 15 digits stay different. */
function wholeNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  const source = context?.source;
  if (typeof value !== "number" || !source || !WHOLE_NUMBER.test(source)) return value;
  if (source.replace("-", "").length > MAX_WHOLE_DIGITS) throw new RangeError("too many digits");
  return BigInt(source);
}

function readJson(text: string): JsonReading {
  try {
    const value: unknown = LONG_DIGITS.test(text)
      ? JSON.parse(text, wholeNumber)
      : JSON.parse(text);
    return { kind: "json", value };
  } catch {
    return NOT_JSON;
  }
}

const isStructure = (value: unknown): value is object =>
  typeof value === "object" && value !== null;
const structuresOf = (reading: JsonReading): object[] =>
  reading.kind === "json" && isStructure(reading.value) ? [reading.value] : [];

/** Whether brackets nest deeper than Python reads. One inside a text counts, which is harmless. */
function nestsTooDeep(text: string): boolean {
  let depth = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === "[" || char === "{") depth++;
    if (char === "]" || char === "}") depth = Math.max(0, depth - 1);
    if (depth > MAX_DEPTH) return true;
  }
  return false;
}

type Pair = readonly [unknown, unknown];
/** Two values are different, or the same as long as the pairs inside them are. */
type Comparison = Readonly<{ kind: "different" }> | Readonly<{ kind: "same_if"; inner: Pair[] }>;

const DIFFERENT: Comparison = { kind: "different" };
const comparisonOf = (isSame: boolean): Comparison =>
  isSame ? { kind: "same_if", inner: [] } : DIFFERENT;

function compareLists({ left, right }: { left: unknown[]; right: unknown[] }): Comparison {
  if (left.length !== right.length) return DIFFERENT;
  return { kind: "same_if", inner: left.map((item, at): Pair => [item, right[at]]) };
}

function compareObjects({ left, right }: { left: object; right: object }): Comparison {
  const theirs = new Map<string, unknown>(Object.entries(right));
  const mine = Object.entries(left);
  if (mine.length !== theirs.size || mine.some(([key]) => !theirs.has(key))) return DIFFERENT;
  return {
    kind: "same_if",
    inner: mine.map(([key, value]: [string, unknown]): Pair => [value, theirs.get(key)]),
  };
}

/** A whole number and a decimal of the same value are equal, as in Python. */
function isSameNumber({ whole, other }: { whole: bigint; other: number }): boolean {
  return Number.isInteger(other) && BigInt(other) === whole;
}

function comparePair({ pair, normalise }: { pair: Pair; normalise: Normalise }): Comparison {
  const [left, right] = pair;
  if (Array.isArray(left) && Array.isArray(right)) return compareLists({ left, right });
  if (Array.isArray(left) || Array.isArray(right)) return DIFFERENT;
  if (isStructure(left) && isStructure(right)) return compareObjects({ left, right });
  if (typeof left === "string" && typeof right === "string") {
    return comparisonOf(normalise(left) === normalise(right));
  }
  if (typeof left === "bigint" && typeof right === "number") {
    return comparisonOf(isSameNumber({ whole: left, other: right }));
  }
  if (typeof left === "number" && typeof right === "bigint") {
    return comparisonOf(isSameNumber({ whole: right, other: left }));
  }
  return comparisonOf(left === right);
}

/** An explicit stack, so deeply nested values never overflow the call stack. */
function isJsonEqual({ pair, normalise }: { pair: Pair; normalise: Normalise }): boolean {
  const pending: Pair[] = [pair];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const comparison = comparePair({ pair: next, normalise });
    if (comparison.kind === "different") return false;
    for (const inner of comparison.inner) pending.push(inner);
  }
  return true;
}

/** The number a scalar stands for: true is 1, false is 0, "42" is 42. Other text has none. */
function scalarNumberOf(text: string): NumberReading {
  const reading = readJson(text);
  const value = reading.kind === "json" ? reading.value : text;
  if (typeof value === "boolean") return { kind: "number", value: value ? 1 : 0 };
  if (typeof value === "number" || typeof value === "bigint") {
    return { kind: "number", value: Number(value) };
  }
  return typeof value === "string" ? pythonFloatOf(value) : { kind: "text" };
}

/** Python raises on a whole number too large for a float, which the program then answers. */
function isHugeWholeNumber(text: string): boolean {
  const written = text.trim();
  return WHOLE_NUMBER.test(written) && !Number.isFinite(Number(written));
}

const isLeftToProgram = (text: string): boolean => nestsTooDeep(text) || isHugeWholeNumber(text);

const answerOf = ({
  passed,
  equal,
  different,
}: {
  passed: boolean;
  equal: string;
  different: string;
}): ExactMatchAnswer => ({
  kind: "answered",
  answer: { passed, score: passed ? 1 : 0, details: passed ? equal : different },
});

/** The verdict on two texts, as the program gives it. */
export function exactMatchAnswerOf({
  settings,
  output,
  expected,
}: {
  settings: ExactMatchSettings;
  output: string;
  expected: string;
}): ExactMatchAnswer {
  if ([output, expected].some(isLeftToProgram)) return { kind: "left_to_program" };
  const normalise = normaliserOf(settings);
  const equal = `${output} == ${expected}`;

  // A JSON object or list is compared by value, never as text.
  const pair = [output, expected].map(readJson).flatMap(structuresOf);
  if (pair.length === 2) {
    return answerOf({
      passed: isJsonEqual({ pair: [pair[0], pair[1]], normalise }),
      equal,
      different: `Expected the JSON value:\n\t${output}\n\nTo be equal to:\n\t${expected}`,
    });
  }

  const [float, expectedFloat] = [pythonFloatOf(output), pythonFloatOf(expected)];
  if (float.kind === "number" && expectedFloat.kind === "number") {
    return answerOf({
      passed: float.value === expectedFloat.value,
      equal,
      different: `Expected ${output} to be equal to ${expected}`,
    });
  }

  const [number, expectedNumber] = [scalarNumberOf(output), scalarNumberOf(expected)];
  const areNumbers = number.kind === "number" && expectedNumber.kind === "number";
  if (areNumbers && number.value === expectedNumber.value) {
    return answerOf({ passed: true, equal, different: "" });
  }

  const [text, expectedText] = [normalise(output), normalise(expected)];
  return answerOf({
    passed: text === expectedText,
    equal: `${text} == ${expectedText}`,
    different: `Expected:\n\t"${text}"\n\nTo be exactly equal to:\n\t"${expectedText}"`,
  });
}
