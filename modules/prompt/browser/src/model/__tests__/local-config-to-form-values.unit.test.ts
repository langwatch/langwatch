import { describe, expect, it } from "vitest";

import { localConfigToFormValues } from "../prompts/local-config-to-form-values.ts";

describe("localConfigToFormValues", () => {
  describe("when reopening a prompt with a nullable output", () => {
    /** @scenario "Reopening a local prompt preserves nullable outputs" */
    it("keeps the type list and numeric constraint in the initial form", () => {
      const output = {
        identifier: "count",
        type: "json_schema" as const,
        json_schema: { type: ["integer", "null"], minimum: 0 },
      };
      const form = localConfigToFormValues({
        llm: { model: "openai/gpt-5-mini" },
        messages: [],
        inputs: [],
        outputs: [output],
      });
      expect(form.version.configData.outputs).toEqual([output]);
    });
  });
});
