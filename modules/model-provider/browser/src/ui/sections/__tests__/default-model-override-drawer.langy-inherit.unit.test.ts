/**
 * @vitest-environment jsdom
 * The drawer's Langy row previews the model Langy really runs on, by the same chain as the table.
 * Spec: specs/model-providers/langy-default-model-fallback.feature
 */
import { borrowedInheritKey } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { roleInheritOption } from "../default-model-override-drawer.tsx";

describe("roleInheritOption for the Langy row", () => {
  describe("given this config picks a Default model Langy cannot run", () => {
    /** @scenario "The drawer's Langy row inherits only a model Langy can run" */
    it("inherits the wider scope's Default model instead", () => {
      const option = roleInheritOption({
        role: "LANGY",
        config: { DEFAULT: "openai/gpt-5-pro" },
        inherited: {
          [borrowedInheritKey("LANGY", "DEFAULT")]: {
            model: "openai/gpt-5.5",
            source: "role_default",
            scope: "organization",
          },
        },
      });

      expect(option).toEqual({
        model: "openai/gpt-5.5",
        label: "Inherit (Default, from organization)",
      });
    });
  });

  describe("given this config picks a Default model Langy can run", () => {
    it("inherits it from this config", () => {
      const option = roleInheritOption({
        role: "LANGY",
        config: { DEFAULT: "openai/gpt-5.5" },
        inherited: {},
      });

      expect(option).toEqual({
        model: "openai/gpt-5.5",
        label: "Inherit (Default in this config)",
      });
    });
  });

  describe("given only the New prompt model override is set", () => {
    it("inherits it under its own name", () => {
      const option = roleInheritOption({
        role: "LANGY",
        config: { "prompt.create_default": "anthropic/claude-sonnet-4-6" },
        inherited: {},
      });

      expect(option).toEqual({
        model: "anthropic/claude-sonnet-4-6",
        label: "Inherit (New prompt model in this config)",
      });
    });
  });

  describe("given nothing Langy can borrow", () => {
    it("reads Not configured", () => {
      expect(roleInheritOption({ role: "LANGY", config: {}, inherited: {} })).toEqual({
        label: "Not configured",
      });
    });
  });
});
