/**
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import { MAX_AGENT_RUN_PARAMETERS } from "@langwatch/agent-contract";
import { INVALID_JSON_DEFAULT_MESSAGE } from "@langwatch/design-system/json-value-text";
import { describe, expect, it } from "vitest";

import {
  BLANK_RUN_PARAMETER_ROW,
  editedRunParameterRows,
  rowWithType,
  runParameterRowsFrom,
  runParametersToSave,
  type RunParameterRow,
} from "../run-parameter-rows.ts";

function row(fields: Partial<RunParameterRow>): RunParameterRow {
  return { ...BLANK_RUN_PARAMETER_ROW, ...fields };
}

function saveOf(rows: RunParameterRow[]) {
  return runParametersToSave({ state: editedRunParameterRows({ rows }) });
}

describe("runParameterRowsFrom", () => {
  describe("given a stored declaration with every field", () => {
    it("shows each field as the row's text", () => {
      const state = runParameterRowsFrom({
        stored: [
          {
            name: "world",
            type: "string",
            options: ["empty", "busy"],
            defaultValue: "busy",
            required: true,
            description: "Which project state",
          },
        ],
      });

      expect(state).toEqual({
        touched: false,
        rows: [
          {
            name: "world",
            type: "string",
            options: "empty, busy",
            defaultValue: "busy",
            required: true,
            description: "Which project state",
            loadedOptions: { text: "empty, busy", type: "string", values: ["empty", "busy"] },
          },
        ],
      });
    });
  });

  describe("given a stored option containing a comma", () => {
    it("keeps it whole when another row is edited", () => {
      const { rows } = runParameterRowsFrom({
        stored: [{ name: "city", type: "string", options: ["New York, NY", "Boston"] }],
      });
      const save = saveOf([...rows, row({ name: "extra" })]);

      expect(save).toMatchObject({
        ok: true,
        patch: { runParameters: [{ options: ["New York, NY", "Boston"] }, { name: "extra" }] },
      });
    });
  });

  describe("given a stored object or list default", () => {
    const stored = [
      { name: "account", defaultValue: { id: 12 } },
      { name: "ids", defaultValue: [1, 2] },
    ];

    /** @scenario "An authored agent's object default survives an edit of the agent" */
    it("shows it as JSON and saves it back unchanged when another row is edited", () => {
      const { rows } = runParameterRowsFrom({ stored });
      expect(rows.map((entry) => entry.defaultValue)).toEqual(['{"id":12}', "[1,2]"]);
      expect(rows.map((entry) => entry.type)).toEqual(["json", "json"]);

      const save = saveOf([...rows, row({ name: "extra" })]);

      expect(save).toMatchObject({
        ok: true,
        patch: { runParameters: [...stored, { name: "extra" }] },
      });
    });

    it("reads an edited default as JSON", () => {
      const [account] = runParameterRowsFrom({ stored }).rows;
      const save = saveOf([{ ...account!, defaultValue: '{"id":13}' }]);

      expect(save).toMatchObject({
        ok: true,
        patch: { runParameters: [{ name: "account", defaultValue: { id: 13 } }] },
      });
    });

    it("refuses an edited default that is not a JSON object or list on its row", () => {
      const [account] = runParameterRowsFrom({ stored }).rows;
      const save = saveOf([{ ...account!, defaultValue: '{"id":' }]);

      expect(save).toEqual({ ok: false, errors: { rows: [INVALID_JSON_DEFAULT_MESSAGE] } });
    });
  });

  describe("given a string row switched to the JSON type", () => {
    const switched = rowWithType({
      row: row({ name: "account", options: "a, b", defaultValue: '{"id":"a1"}' }),
      type: "json",
    });

    it("saves its default as that object, untyped and with no options", () => {
      expect(saveOf([switched])).toEqual({
        ok: true,
        patch: { runParameters: [{ name: "account", defaultValue: { id: "a1" } }] },
      });
    });
  });

  describe("given a JSON row with no default", () => {
    it("saves untyped and reloads as JSON, so it is not narrowed to text", () => {
      const saved = saveOf([row({ name: "payload", type: "json" })]);
      expect(saved).toEqual({ ok: true, patch: { runParameters: [{ name: "payload" }] } });

      const stored = saved.ok ? saved.patch.runParameters : [];
      const [reloaded] = runParameterRowsFrom({ stored }).rows;
      expect(reloaded?.type).toBe("json");
      expect(saveOf([reloaded!])).toEqual(saved);
    });
  });

  describe("given a string row whose default starts with a bracket", () => {
    it("saves it as a string, since only the JSON type reads JSON", () => {
      const greeting = row({ name: "greeting", defaultValue: "[EN] Hello" });

      expect(saveOf([greeting])).toEqual({
        ok: true,
        patch: {
          runParameters: [{ name: "greeting", type: "string", defaultValue: "[EN] Hello" }],
        },
      });
    });
  });

  describe("given stored options that mix valid values with an object and null", () => {
    /** @scenario "Run parameter rows seeded from a stored list it cannot read are left as stored" */
    it("keeps only the string, number and boolean options, in order", () => {
      const { rows } = runParameterRowsFrom({
        stored: [{ name: "mix", options: ["a", { x: 1 }, 2, null, true] }],
      });

      expect(rows[0]?.loadedOptions?.values).toEqual(["a", 2, true]);
      expect(rows[0]?.options).toBe("a, 2, true");
    });
  });

  describe("given a stored declaration with no type and a number default", () => {
    it("reads it as a number parameter", () => {
      const state = runParameterRowsFrom({ stored: [{ name: "limit", defaultValue: 3 }] });

      expect(state.rows[0]?.type).toBe("number");
    });
  });

  describe("given no stored list", () => {
    it("holds no rows", () => {
      expect(runParameterRowsFrom({ stored: undefined }).rows).toEqual([]);
    });
  });
});

describe("runParametersToSave", () => {
  describe("given a stored list the schema refuses", () => {
    /** @scenario "Run parameter rows seeded from a stored list it cannot read are left as stored" */
    it("leaves runParameters out of the save while the rows are untouched", () => {
      const state = runParameterRowsFrom({
        stored: ["not an entry", { name: "my-world" }, { name: "world" }],
      });

      expect(state.rows.map(({ name }) => name)).toEqual(["my-world", "world"]);
      expect(runParametersToSave({ state })).toEqual({ ok: true, patch: {} });
    });
  });

  describe("given every row was removed", () => {
    it("sends an empty list, which clears the stored one", () => {
      expect(saveOf([])).toEqual({ ok: true, patch: { runParameters: [] } });
    });
  });

  describe("given a row with empty optional fields", () => {
    it("sends only its name and type", () => {
      expect(saveOf([row({ name: " world " })])).toEqual({
        ok: true,
        patch: { runParameters: [{ name: "world", type: "string" }] },
      });
    });
  });

  describe("given a number row", () => {
    /** @scenario "An agent editor saves a number parameter's options and default as numbers" */
    it("sends its options and default as numbers", () => {
      const save = saveOf([
        row({ name: "max_items", type: "number", options: "5, 10", defaultValue: "10" }),
      ]);

      expect(save).toEqual({
        ok: true,
        patch: {
          runParameters: [
            { name: "max_items", type: "number", options: [5, 10], defaultValue: 10 },
          ],
        },
      });
    });

    it("refuses a value that is not a number on its row", () => {
      const save = saveOf([row({ name: "max_items", type: "number", defaultValue: "ten" })]);

      expect(save.ok).toBe(false);
      expect(!save.ok && save.errors.rows[0]).toContain('"ten"');
    });
  });

  describe("given a boolean row", () => {
    it("sends its default as a boolean", () => {
      const save = saveOf([row({ name: "verbose", type: "boolean", defaultValue: "false" })]);

      expect(save).toEqual({
        ok: true,
        patch: { runParameters: [{ name: "verbose", type: "boolean", defaultValue: false }] },
      });
    });
  });

  describe("given a row with no name", () => {
    it("asks for a name on that row", () => {
      const save = saveOf([row({ name: "world" }), row({})]);

      expect(save.ok).toBe(false);
      expect(!save.ok && save.errors.rows).toEqual([void 0, "Enter a parameter name."]);
    });
  });

  describe("given two rows with one name", () => {
    /** @scenario "An agent editor shows a repeated run parameter name on the second row" */
    it("shows the duplicate on the second row and cannot be saved", () => {
      const save = saveOf([row({ name: "world" }), row({ name: "world" })]);

      expect(save.ok).toBe(false);
      expect(!save.ok && save.errors.rows[0]).toBeUndefined();
      expect(!save.ok && save.errors.rows[1]).toContain("Duplicate");
    });
  });

  describe("given a default outside the row's options", () => {
    /** @scenario "An agent editor shows a run parameter default outside its options on its row" */
    it("shows that the default must be one of the options and cannot be saved", () => {
      const save = saveOf([row({ name: "world", options: "empty, busy", defaultValue: "half" })]);

      expect(save.ok).toBe(false);
      expect(!save.ok && save.errors.rows[0]).toContain("one of the parameter's options");
    });
  });

  describe("given a string default with stray spaces that matches an option", () => {
    it("trims the default like the options and accepts it", () => {
      const save = saveOf([row({ name: "region", options: "eu, us", defaultValue: "eu " })]);

      expect(save.ok && save.patch).toEqual({
        runParameters: [
          { name: "region", type: "string", options: ["eu", "us"], defaultValue: "eu" },
        ],
      });
    });
  });

  describe("given more rows than the limit", () => {
    /** @scenario "An agent editor holds at most twenty run parameters" */
    it("refuses the list with the limit and accepts twenty", () => {
      const rows = Array.from({ length: MAX_AGENT_RUN_PARAMETERS + 1 }, (_, index) =>
        row({ name: `p_${index}` }),
      );

      const refused = saveOf(rows);
      expect(refused.ok).toBe(false);
      expect(!refused.ok && refused.errors.list).toContain(String(MAX_AGENT_RUN_PARAMETERS));
      expect(saveOf(rows.slice(0, MAX_AGENT_RUN_PARAMETERS)).ok).toBe(true);
    });
  });
});

describe("rowWithType", () => {
  describe("when a string row becomes boolean", () => {
    it("clears the options and a default a boolean cannot hold", () => {
      const next = rowWithType({
        row: row({ name: "verbose", options: "a, b", defaultValue: "a" }),
        type: "boolean",
      });

      expect(next).toEqual(row({ name: "verbose", type: "boolean" }));
    });
  });
});
