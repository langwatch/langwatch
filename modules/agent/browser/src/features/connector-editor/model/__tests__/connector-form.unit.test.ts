/**
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { CONNECTOR_SECRET_NAMES_MAX } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import {
  BLANK_RUN_PARAMETER_ROW,
  editedRunParameterRows,
} from "../../../../model/run-parameter-rows.ts";
import { checkConnectorForm, formFromAgent } from "../connector-form.ts";
import { CALL_STARTER } from "../connector-starters.ts";
import { BLANK_FIXTURE_TYPE_ROW, editedFixtureTypeRows } from "../fixture-type-rows.ts";

describe("formFromAgent", () => {
  describe("given a saved config the schema now refuses", () => {
    /** @scenario "Reopening a connector whose saved config no longer parses keeps its blocks" */
    it("keeps its blocks and picks instead of the starter code", () => {
      const secretNames = Array.from(
        { length: CONNECTOR_SECRET_NAMES_MAX + 1 },
        (_, index) => `KEY_${index}`,
      );

      const form = formFromAgent({
        name: "Shop connector",
        config: {
          call: { language: "python", code: "call()" },
          setup: { language: "python", code: "setup()" },
          teardown: { language: "python", code: "teardown()" },
          secretNames,
          fixturesDatasetId: "dataset_1",
          timeoutMs: 30_000,
          description: "kept as stored",
        },
      });

      expect(form).toEqual({
        name: "Shop connector",
        callCode: "call()",
        setupCode: "setup()",
        teardownCode: "teardown()",
        secretNames,
        timeoutSeconds: "30",
        runParameters: { rows: [], touched: false },
        fixtureTypes: { rows: [], touched: false },
        kept: { fixturesDatasetId: "dataset_1", description: "kept as stored" },
      });
      expect(form.callCode).not.toBe(CALL_STARTER);
    });
  });
});

describe("checkConnectorForm", () => {
  const call = { language: "python", code: "call()" };
  const saved = {
    name: "Shop connector",
    config: { call, secretNames: [], runParameters: [{ name: "world" }] },
  };

  describe("given a saved connector's run parameters left untouched", () => {
    /** @scenario "Saving an agent editor without touching its run parameters keeps the stored list" */
    it("leaves runParameters out of the config, so the stored list is kept", () => {
      const check = checkConnectorForm(formFromAgent(saved));

      expect(check).toEqual({ ok: true, config: { call, secretNames: [] } });
    });
  });

  describe("given a run parameter the user adds", () => {
    /** @scenario "The HTTP, code, workflow and Scenario Connector editors each save the run parameters they show" */
    it("puts the parameter in the config to save", () => {
      const form = formFromAgent(saved);
      const rows = [{ ...BLANK_RUN_PARAMETER_ROW, name: "world" }];
      const check = checkConnectorForm({
        ...form,
        runParameters: editedRunParameterRows({ rows }),
      });

      expect(check.ok && check.config.runParameters).toEqual([{ name: "world", type: "string" }]);
    });
  });

  describe("given its run parameters were all removed", () => {
    it("sends an empty list", () => {
      const form = formFromAgent(saved);
      const check = checkConnectorForm({
        ...form,
        runParameters: editedRunParameterRows({ rows: [] }),
      });

      expect(check.ok && check.config.runParameters).toEqual([]);
    });
  });

  describe("given a run parameter row with a problem", () => {
    it("refuses the form with the row's problem", () => {
      const form = formFromAgent(saved);
      const rows = [{ ...BLANK_RUN_PARAMETER_ROW, name: "my-world" }];
      const check = checkConnectorForm({
        ...form,
        runParameters: editedRunParameterRows({ rows }),
      });

      expect(check.ok).toBe(false);
      expect(!check.ok && check.errors.runParameters?.rows[0]).toBeDefined();
    });
  });
});

describe("given a connector's fixture types", () => {
  const call = { language: "python", code: "call()" };
  const users = {
    name: "users",
    list: true,
    description: "Shop users",
    schema: {
      type: "object",
      properties: { role: { type: "string", default: "member" } },
      required: [],
    },
  };
  const saved = {
    name: "Shop connector",
    config: { call, secretNames: [], fixtureTypes: [users], fixturesDatasetId: "dataset_1" },
  };

  /** @scenario "The connector editor form keeps a saved connector's fixture types" */
  it("loads each stored fixture type into a row", () => {
    const form = formFromAgent(saved);

    expect(form.fixtureTypes.rows).toEqual([
      {
        name: "users",
        list: true,
        description: "Shop users",
        schemaText: JSON.stringify(users.schema, null, 2),
      },
    ]);
    expect(form.fixtureTypes.touched).toBe(false);
  });

  /** @scenario "The connector editor form keeps a saved connector's fixture types" */
  it("writes the stored fixture types and fixtures dataset back unchanged while untouched", () => {
    const check = checkConnectorForm(formFromAgent(saved));

    expect(check).toEqual({ ok: true, config: saved.config });
  });

  /** @scenario "The connector editor form keeps a saved connector's fixture types" */
  it("saves edited rows as checked fixture types", () => {
    const form = formFromAgent(saved);
    const usersRow = {
      name: "users",
      list: true,
      description: "",
      schemaText: JSON.stringify(users.schema),
    };
    const check = checkConnectorForm({
      ...form,
      fixtureTypes: editedFixtureTypeRows({
        rows: [usersRow, { ...BLANK_FIXTURE_TYPE_ROW, name: "project" }],
      }),
    });

    expect(check.ok && check.config.fixtureTypes).toEqual([
      { name: "users", list: true, schema: users.schema },
      {
        name: "project",
        list: false,
        schema: { type: "object", properties: {}, required: [] },
      },
    ]);
  });

  /** @scenario "The connector editor form keeps a saved connector's fixture types" */
  it("saves no fixtureTypes key for a new connector that declares none", () => {
    const check = checkConnectorForm(formFromAgent({ name: "New", config: { call } }));

    expect(check.ok && "fixtureTypes" in check.config).toBe(false);
  });

  it("refuses a row with an empty name or a schema that is not JSON, per row", () => {
    const form = formFromAgent(saved);
    const check = checkConnectorForm({
      ...form,
      fixtureTypes: editedFixtureTypeRows({
        rows: [
          { ...BLANK_FIXTURE_TYPE_ROW, name: " " },
          { ...BLANK_FIXTURE_TYPE_ROW, name: "orders", schemaText: "{" },
        ],
      }),
    });

    expect(!check.ok && check.errors.fixtureTypes?.rows).toEqual([
      "Enter a fixture type name.",
      "The schema is not valid JSON.",
    ]);
  });

  it("puts a name a run parameter also declares on its row", () => {
    const form = formFromAgent({
      ...saved,
      config: { ...saved.config, runParameters: [{ name: "users" }], fixtureTypes: [] },
    });
    const check = checkConnectorForm({
      ...form,
      fixtureTypes: editedFixtureTypeRows({ rows: [{ ...BLANK_FIXTURE_TYPE_ROW, name: "users" }] }),
    });

    expect(!check.ok && check.errors.fixtureTypes?.rows[0]).toBe(
      '"users" is declared as both a run parameter and a fixture type',
    );
  });
});
