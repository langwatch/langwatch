/**
 * What marks a captured value as holding a tool's data, and how far it is read to find out.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it, vi } from "vitest";

import { isFreeOfRoles, isFreeOfToolMarks } from "../trace-tool-mark-scan.rules.ts";

const MARKED: [mark: string, value: unknown][] = [
  ["a result by its role", { role: "tool", content: "x" }],
  ["a call by its type", { type: "tool_use" }],
  ["the id of a call", { call_id: "c1" }],
  ["a type with a tool's word", { type: "ToolMessage" }],
  ["a kind with a tool's word", { kind: "function-result" }],
  ["a class with a tool's word", { type: "constructor", id: ["langchain", "ToolMessage"] }],
  ["a tool_output", { tool_output: "x" }],
  ["a toolOutput", { toolOutput: "x" }],
  ["an XMLTool", { XMLTool: "x" }],
  ["a tooloutput", { tooloutput: "x" }],
  ["an observation", { observation: "x" }],
  ["intermediateSteps", { intermediateSteps: ["x"] }],
  ["an action input", { "action.input": "x" }],
  ["executable code", { executable_code: "x" }],
  ["a name beside arguments", { name: "lookup", arguments: { a: "x" } }],
  ["an action beside kwargs", { action: "lookup", kwargs: { a: "x" } }],
  ["an input beside a result", { input: "x", result: "y" }],
  ["ReAct steps", "Action: lookup\nAction Input: x"],
  ["a printed result", "ran ToolCallResult(tool_name='x')"],
  ["a tool's name as a value", { key: "tool_output", value: "x" }],
];

describe("given a value that holds a tool's mark", () => {
  /** @scenario "One tool mark hides every named field of a value" */
  it.each(MARKED)("finds %s, at any depth and in JSON text", (_mark, value) => {
    expect(isFreeOfToolMarks(value)).toBe(false);
    expect(isFreeOfToolMarks({ answer: "yes", rows: [{ row: value }] })).toBe(false);
    expect(isFreeOfToolMarks({ row: JSON.stringify([JSON.stringify(value)]) })).toBe(false);
  });
});

describe("given a value that only sounds like it holds one", () => {
  /** @scenario "A field named as speech is shown in a value with no tool mark" */
  it.each<[what: string, value: unknown]>([
    ["empty and counted fields", { tool_calls: [], tool_name: null, function_count: 3 }],
    ["what a request offers", { tools: [{ name: "x", parameters: { a: "y" } }], tool_choice: "x" }],
    ["a word that holds the letters", { toolbox: "red", functional: "yes", stool: "oak" }],
    ["prose about tools", { answer: "The tools you need are a hammer and a saw." }],
    ["an action alone", { answer: "yes", action: "refund" }],
    ["a question with its answer", { question: "How?", answer: "So." }],
  ])("does not take %s for a mark", (_what, value) => {
    expect(isFreeOfToolMarks(value)).toBe(true);
  });
});

describe("given a value that names a role", () => {
  /** @scenario "An assistant's JSON answer is shown whole on a model's step alone" */
  it("finds it at any depth and in JSON text", () => {
    expect(isFreeOfRoles({ log: [{ role: "user" }] })).toBe(false);
    expect(isFreeOfRoles({ log: JSON.stringify([{ role: "user" }]) })).toBe(false);
    expect(isFreeOfRoles({ answer: "The role of a judge." })).toBe(true);
  });
});

/** A value nested so its innermost text is `depth` levels down, as objects or as JSON in JSON. */
const nestedTo = (depth: number): unknown =>
  Array.from({ length: depth }).reduce<unknown>((inner) => ({ a: inner }), "x");

describe("given a value at the reading limits", () => {
  /** @scenario "A value beyond the reading limits shows no named field" */
  it("reads 64 levels and takes the next for a mark", () => {
    expect(isFreeOfToolMarks(nestedTo(64))).toBe(true);
    expect(isFreeOfToolMarks(nestedTo(65))).toBe(false);
  });

  /** @scenario "A value beyond the reading limits shows no named field" */
  it("counts a text that holds JSON as a level", () => {
    expect(isFreeOfToolMarks(JSON.stringify(nestedTo(63)))).toBe(true);
    expect(isFreeOfToolMarks(JSON.stringify(nestedTo(64)))).toBe(false);
  });

  /** @scenario "A value beyond the reading limits shows no named field" */
  it("reads 20,000 values and takes one more for a mark", () => {
    const listOf = (values: number) => Array.from({ length: values - 1 }, () => "x");

    expect(isFreeOfToolMarks(listOf(20_000))).toBe(true);
    expect(isFreeOfToolMarks(listOf(20_001))).toBe(false);
  });
});

/** Characters every regular expression is given while scanning a value. */
function countReadCharacters(value: unknown): number {
  const exec = vi.spyOn(RegExp.prototype, "exec");
  try {
    isFreeOfToolMarks(value);

    return exec.mock.calls.reduce((read, [text]) => read + text.length, 0);
  } finally {
    exec.mockRestore();
  }
}

type ScanCase = [what: string, valueOf: (size: number) => unknown];

describe("given four times as much to scan", () => {
  /** @scenario "A value beyond the reading limits shows no named field" */
  it.each<ScanCase>([
    ["records", (size) => Array.from({ length: size }, () => ({ answer: "yes", note: "fine" }))],
    ["one long text", (size) => ({ answer: "a word ".repeat(size) })],
    ["printed tools with no bracket", (size) => ({ answer: "ToolCall ".repeat(size) })],
    ["JSON answers", (size) => Array.from({ length: size }, () => '{"answer":"yes"}')],
  ])("does at most six times the work on %s", (_what, valueOf) => {
    expect(countReadCharacters(valueOf(800))).toBeLessThan(6 * countReadCharacters(valueOf(200)));
  });
});
