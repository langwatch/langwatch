/**
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { CONNECTOR_SECRET_NAMES_MAX } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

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
        kept: { fixturesDatasetId: "dataset_1", description: "kept as stored" },
      });
      expect(form.callCode).not.toBe(CALL_STARTER);
    });
  });
});

describe("checkConnectorForm", () => {
  const call = { language: "python", code: "call()" };

  describe("given a saved connector's run parameters", () => {
    /** @scenario "Saving an agent editor without touching its run parameters keeps the stored list" */
    it("leaves runParameters out of the config, so the stored list is kept", () => {
      const saved = {
        name: "Shop connector",
        config: { call, secretNames: [], runParameters: [{ name: "world" }] },
      };

      const check = checkConnectorForm(formFromAgent(saved));

      expect(check).toEqual({ ok: true, config: { call, secretNames: [] } });
    });
  });

  describe("given a connector's fixture types and derived input schema", () => {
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
      config: {
        call,
        secretNames: [],
        fixtureTypes: [users],
        fixturesDatasetId: "dataset_1",
        inputSchema: { type: "object", properties: { tier: { type: "string" } } },
        inputSchemaUsedBy: { tier: ["call"] },
      },
    };

    /** @scenario "The connector editor form keeps a saved connector's fixture types" */
    it("writes them back unchanged, since the editor shows them read only", () => {
      const check = checkConnectorForm(formFromAgent(saved));

      expect(check).toEqual({ ok: true, config: saved.config });
    });

    /** @scenario "The connector editor form keeps a saved connector's fixture types" */
    it("saves no fixtureTypes key for a new connector that declares none", () => {
      const check = checkConnectorForm(formFromAgent({ name: "New", config: { call } }));

      expect(check.ok && "fixtureTypes" in check.config).toBe(false);
    });
  });
});
