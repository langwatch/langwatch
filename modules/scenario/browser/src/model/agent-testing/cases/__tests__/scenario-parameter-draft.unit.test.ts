/**
 * The scenario editor's parameter rows.
 * @see specs/features/agent-testing/cases-table.feature
 */

import type { ScenarioParameterDefinition } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import {
  definitionsFromDraft,
  draftFromDefinitions,
  draftProblems,
} from "../scenario-parameter-draft.ts";

describe("given a typed scalar, an object, a list and a secret", () => {
  const definitions: ScenarioParameterDefinition[] = [
    { name: "order_id", type: "string", description: "The order", defaultValue: "007" },
    { name: "account", defaultValue: { this: 12 } },
    { name: "users", defaultValue: [{ role: "ADMIN" }, { role: "MEMBER", name: "Bo" }] },
    { name: "api_token", secret: true },
  ];

  describe("when they are read as rows and turned back into declarations", () => {
    /** @scenario "The parameter rows turn into declarations and back" */
    it("keeps the scalar's type, the object and list values, and the secret", () => {
      const draft = draftFromDefinitions(definitions);

      expect(draft).toEqual([
        { name: "order_id", raw: "007" },
        { name: "account", raw: '{"this":12}' },
        { name: "users", raw: '[{"role":"ADMIN"},{"role":"MEMBER","name":"Bo"}]' },
      ]);
      expect(definitionsFromDraft({ draft, existing: definitions })).toEqual(definitions);
    });
  });
});

describe("given an untyped row", () => {
  const read = (raw: string) =>
    definitionsFromDraft({ draft: [{ name: "account", raw }], existing: [] })[0]?.defaultValue;
  const problems = (raw: string) =>
    draftProblems({ draft: [{ name: "account", raw }], existing: [] });

  it("reads text starting with { as an object", () => {
    expect(read('{ "this": 12 }')).toEqual({ this: 12 });
    expect(problems('{ "this": 12 }')).toEqual([]);
  });

  it("reads text starting with [ as a list", () => {
    expect(read("[1,2]")).toEqual([1, 2]);
  });

  it("refuses JSON that does not parse on its row", () => {
    expect(problems("{ broken")).toEqual([{ row: 0, message: "Not valid JSON" }]);
  });

  it("reads quoted text as text, and shows it quoted again", () => {
    expect(read('"{ broken"')).toBe("{ broken");
    expect(draftFromDefinitions([{ name: "account", defaultValue: "{ broken" }])).toEqual([
      { name: "account", raw: '"{ broken"' },
    ]);
  });
});

describe("given a row typed as text", () => {
  it("keeps JSON-looking text as text", () => {
    const existing: ScenarioParameterDefinition[] = [{ name: "note", type: "string" }];
    const [declared] = definitionsFromDraft({
      draft: [{ name: "note", raw: '{ "this": 12 }' }],
      existing,
    });
    expect(declared?.defaultValue).toBe('{ "this": 12 }');
    expect(draftProblems({ draft: [{ name: "note", raw: "{ broken" }], existing })).toEqual([]);
  });
});

describe("given a declaration typed as text that stores an object default", () => {
  const existing: ScenarioParameterDefinition[] = [
    { name: "account", type: "string", defaultValue: { id: 12 } },
  ];

  it("saves the object back unchanged when its row is untouched", () => {
    const draft = draftFromDefinitions(existing);

    expect(definitionsFromDraft({ draft, existing })).toEqual(existing);
  });

  it("reads an edited row as text", () => {
    const [declared] = definitionsFromDraft({
      draft: [{ name: "account", raw: '{"id":13}' }],
      existing,
    });
    expect(declared?.defaultValue).toBe('{"id":13}');
  });
});
