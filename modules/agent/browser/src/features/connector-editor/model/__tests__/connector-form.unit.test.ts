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

describe("given a connector saved with fixture types", () => {
  const call = { language: "python", code: "call()" };
  const users = {
    name: "users",
    list: true,
    schema: { type: "object", properties: { role: { type: "string", default: "member" } } },
  };
  const saved = {
    name: "Shop connector",
    config: { call, secretNames: [], fixtureTypes: [users, "unreadable"], fixturesDatasetId: "d1" },
  };

  /** @scenario "The connector editor form writes a saved connector's fixture types back unchanged" */
  it("keeps the stored fixture types out of the form and writes them back unchanged", () => {
    const form = formFromAgent(saved);

    expect(form.kept).toEqual({ fixtureTypes: saved.config.fixtureTypes, fixturesDatasetId: "d1" });
    expect(checkConnectorForm(form)).toEqual({ ok: true, config: saved.config });
  });

  /** @scenario "The connector editor form writes a saved connector's fixture types back unchanged" */
  it("saves no fixtureTypes key for a new connector", () => {
    const check = checkConnectorForm(formFromAgent({ name: "New", config: { call } }));

    expect(check.ok && "fixtureTypes" in check.config).toBe(false);
  });
});
