/**
 * The Scenario Connector agent's config as the agent module reads it (ADR-194).
 * @vitest-environment node
 * @see modules/agent/specs/scenario-connector-agent.feature
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { describe, expect, it } from "vitest";

import {
  CONNECTOR_BLOCK_MAX_BYTES,
  CONNECTOR_SECRET_NAMES_MAX,
  CONNECTOR_TIMEOUT_MIN_MS,
  MAX_CALL_TIMEOUT_MS,
  connectorAgentConfigSchema,
  parseAgentConfig,
} from "../index.ts";

const block = (code = "def execute(input):\n    return {'reply': 'hi'}\n") => ({
  language: "python",
  code,
});

const full = {
  call: block(),
  setup: block("def execute(input):\n    return {'state': {'accountId': 'acc_1'}}\n"),
  teardown: block("def execute(input):\n    return {'deleted': 1}\n"),
  secretNames: ["SHOP_ADMIN_KEY", "SHOP_BASE_URL"],
  timeoutMs: 30_000,
};

describe("connectorAgentConfigSchema", () => {
  describe("given a config with every field", () => {
    /** @scenario "A connector config keeps every field it is saved with" */
    it("keeps every field when parsed for the connector type", () => {
      expect(parseAgentConfig("connector", full)).toEqual(full);
    });
  });

  describe("given a config with only a call block", () => {
    it("defaults the secret names to none", () => {
      expect(connectorAgentConfigSchema.parse({ call: block() })).toEqual({
        call: block(),
        secretNames: [],
      });
    });
  });

  describe("given a config without a call block", () => {
    /** @scenario "A connector agent needs a call block" */
    it("is refused", () => {
      expect(connectorAgentConfigSchema.validate({ setup: block() })).toBe(false);
    });
  });

  describe("given a block that breaks the block rules", () => {
    /** @scenario "A connector block is Python and at most 64 KiB" */
    it.each([
      ["in another language", { language: "javascript", code: "return 1" }],
      ["with no code", { language: "python", code: "" }],
      ["with code over 64 KiB", block("#".repeat(CONNECTOR_BLOCK_MAX_BYTES + 1))],
    ])("refuses a block %s", (_case, call) => {
      expect(connectorAgentConfigSchema.validate({ call })).toBe(false);
    });

    it("accepts code of exactly 64 KiB", () => {
      const call = block("#".repeat(CONNECTOR_BLOCK_MAX_BYTES));
      expect(connectorAgentConfigSchema.validate({ call })).toBe(true);
    });
  });

  describe("given a secret name that is not a project secret name", () => {
    /** @scenario "A connector names its secrets by their project secret names" */
    it.each(["shop_key", "1KEY", "SHOP-KEY", ""])("refuses %j", (name) => {
      expect(connectorAgentConfigSchema.validate({ call: block(), secretNames: [name] })).toBe(
        false,
      );
    });
  });

  describe("given more secret names than a connector may name", () => {
    const names = (count: number) => Array.from({ length: count }, (_, index) => `KEY_${index}`);

    /** @scenario "A connector config names at most 50 secrets" */
    it("refuses 51 names and accepts 50", () => {
      expect(CONNECTOR_SECRET_NAMES_MAX).toBe(50);
      expect(connectorAgentConfigSchema.validate({ call: block(), secretNames: names(51) })).toBe(
        false,
      );
      expect(connectorAgentConfigSchema.validate({ call: block(), secretNames: names(50) })).toBe(
        true,
      );
    });
  });

  describe("given a call timeout over the call limit", () => {
    /** @scenario "A connector's call timeout is at most 300 seconds" */
    it("refuses one millisecond over 300 seconds and accepts 300 seconds", () => {
      expect(MAX_CALL_TIMEOUT_MS).toBe(300_000);
      expect(
        connectorAgentConfigSchema.validate({ call: block(), timeoutMs: MAX_CALL_TIMEOUT_MS + 1 }),
      ).toBe(false);
      expect(
        connectorAgentConfigSchema.validate({ call: block(), timeoutMs: MAX_CALL_TIMEOUT_MS }),
      ).toBe(true);
    });
  });

  describe("given a call timeout under the minimum", () => {
    /** @scenario "A connector's call timeout is at least 6 seconds" */
    it("refuses one millisecond under 6 seconds and accepts 6 seconds", () => {
      expect(CONNECTOR_TIMEOUT_MIN_MS).toBe(6_000);
      expect(
        connectorAgentConfigSchema.validate({
          call: block(),
          timeoutMs: CONNECTOR_TIMEOUT_MIN_MS - 1,
        }),
      ).toBe(false);
      expect(
        connectorAgentConfigSchema.validate({ call: block(), timeoutMs: CONNECTOR_TIMEOUT_MIN_MS }),
      ).toBe(true);
    });
  });

  describe("given a config stored with a fixtures dataset", () => {
    /** @scenario "A stored connector config with a fixtures dataset still parses and keeps it" */
    it("keeps the fixturesDatasetId", () => {
      const stored = { call: block(), secretNames: [], fixturesDatasetId: "dataset_1" };

      expect(parseAgentConfig("connector", stored)).toEqual(stored);
    });
  });

  describe("given a config stored with run parameters and fixture types", () => {
    /** @scenario "A connector config declares no run parameters or fixture types" */
    it("keeps neither", () => {
      const stored = {
        call: block(),
        secretNames: [],
        runParameters: [{ name: "world" }],
        fixtureTypes: [{ name: "users", list: true, schema: { type: "object" } }],
      };

      expect(parseAgentConfig("connector", stored)).toEqual({ call: block(), secretNames: [] });
    });
  });
});
