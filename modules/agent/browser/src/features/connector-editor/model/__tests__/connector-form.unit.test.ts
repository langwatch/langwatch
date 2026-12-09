/**
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { CONNECTOR_SECRET_NAMES_MAX } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import { checkConnectorForm, formFromAgent } from "../connector-form.ts";
import { CALL_STARTER, SETUP_STARTER, TEARDOWN_STARTER } from "../connector-starters.ts";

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

describe("formFromAgent without setup or teardown", () => {
  /** @scenario "Setup and teardown are always there as pass-throughs" */
  it("seeds the pass-through starters", () => {
    const form = formFromAgent({
      name: "Shop connector",
      config: { call: { language: "python", code: "call()" }, secretNames: [] },
    });

    expect(form.setupCode).toBe(SETUP_STARTER);
    expect(form.teardownCode).toBe(TEARDOWN_STARTER);
  });
});

describe("checkConnectorForm", () => {
  const call = { language: "python", code: "call()" };

  describe("given the setup and teardown are still the pass-through starters", () => {
    /** @scenario "An untouched setup or teardown does not run" */
    it("saves neither block, so a run starts no sandbox for them", () => {
      const check = checkConnectorForm(formFromAgent({ name: "New", config: { call } }));

      expect(check).toEqual({ ok: true, config: { call, secretNames: [] } });
    });

    /** @scenario "An untouched setup or teardown does not run" */
    it("saves a blank setup or teardown as absent too", () => {
      const form = { ...formFromAgent({ name: "New", config: { call } }), setupCode: "  \n" };

      expect(checkConnectorForm(form)).toEqual({ ok: true, config: { call, secretNames: [] } });
    });
  });

  describe("given a setup or teardown the user wrote", () => {
    /** @scenario "An untouched setup or teardown does not run" */
    it("saves it", () => {
      const setup = { language: "python", code: "setup()" };
      const form = { ...formFromAgent({ name: "New", config: { call } }), setupCode: "setup()" };

      expect(checkConnectorForm(form)).toEqual({
        ok: true,
        config: { call, setup, secretNames: [] },
      });
    });
  });

  describe("given a saved connector's run parameters and fixture types", () => {
    /** @scenario "The connector editor form no longer carries run parameters or fixture types" */
    it("neither reads nor saves them", () => {
      const saved = {
        name: "Shop connector",
        config: {
          call,
          secretNames: [],
          runParameters: [{ name: "world" }],
          fixtureTypes: [{ name: "users", schema: { type: "object", properties: {} } }],
        },
      };

      const check = checkConnectorForm(formFromAgent(saved));

      expect(check).toEqual({ ok: true, config: { call, secretNames: [] } });
    });
  });
});
