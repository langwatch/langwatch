import { describe, expect, it } from "vitest";

import { splitCodeLines, tokeniseCode } from "../code-tokens.ts";

const joined = (tokens: readonly { text: string }[]) => tokens.map((token) => token.text).join("");
const marked = (tokens: readonly { kind: string; text: string }[]) =>
  tokens.filter((token) => token.kind !== "plain").map((token) => [token.kind, token.text]);

describe("Feature: Code typed into a form reads like code", () => {
  /** @scenario "Code splits into tokens that join back to the text" */
  it("Scenario: Code splits into tokens that join back to the text", () => {
    const prompt = "Grade {{output}} against {{ expected }}.\nBe strict.";
    const query = "-- spans\nselect input AS q FROM trace WHERE name = 'it''s' and x is null";
    const python = 'def f(a):\n    # check\n    return a is None or "x" in a';

    const promptTokens = tokeniseCode({ code: prompt, language: "template" });
    const queryTokens = tokeniseCode({ code: query, language: "sql" });
    const pythonTokens = tokeniseCode({ code: python, language: "python" });

    expect(joined(promptTokens)).toBe(prompt);
    expect(joined(queryTokens)).toBe(query);
    expect(joined(pythonTokens)).toBe(python);
    expect(marked(promptTokens)).toEqual([
      ["variable", "{{output}}"],
      ["variable", "{{ expected }}"],
    ]);
    expect(marked(queryTokens)).toEqual([
      ["comment", "-- spans"],
      ["keyword", "select"],
      ["keyword", "AS"],
      ["keyword", "FROM"],
      ["keyword", "WHERE"],
      ["string", "'it'"],
      ["string", "'s'"],
      ["keyword", "and"],
      ["keyword", "is"],
      ["keyword", "null"],
    ]);
    expect(marked(pythonTokens)).toEqual([
      ["keyword", "def"],
      ["comment", "# check"],
      ["keyword", "return"],
      ["keyword", "is"],
      ["keyword", "None"],
      ["keyword", "or"],
      ["string", '"x"'],
      ["keyword", "in"],
    ]);
  });

  /** @scenario "A condition is coloured in the prompt box" */
  it("colours a condition's tags in a prompt, and no other tag", () => {
    const prompt = "{% if topic %}{{topic}}{% else %}any{% endif %} {% for a in b %}{% if a > 1 %}";
    const tokens = tokeniseCode({ code: prompt, language: "template" });

    expect(joined(tokens)).toBe(prompt);
    expect(marked(tokens)).toEqual([
      ["keyword", "{% if topic %}"],
      ["variable", "{{topic}}"],
      ["keyword", "{% else %}"],
      ["keyword", "{% endif %}"],
    ]);
  });

  it("draws plain code as one plain token and empty code as none", () => {
    expect(tokeniseCode({ code: "SELECT 1", language: "plain" })).toEqual([
      { kind: "plain", text: "SELECT 1" },
    ]);
    expect(tokeniseCode({ code: "", language: "sql" })).toEqual([]);
  });

  it("runs an unclosed string to the end of its line", () => {
    const tokens = tokeniseCode({ code: "x = 'open\ny", language: "python" });
    expect(marked(tokens)).toEqual([["string", "'open"]]);
  });

  it("breaks a multi-line Python string across lines, keeping its kind", () => {
    const tokens = tokeniseCode({ code: 'x = """a\nb"""\n', language: "python" });
    const lines = splitCodeLines({ tokens });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual([
      { kind: "plain", text: "x = " },
      { kind: "string", text: '"""a' },
    ]);
    expect(lines[1]).toEqual([{ kind: "string", text: 'b"""' }]);
    expect(lines[2]).toEqual([]);
  });
});
