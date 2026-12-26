import type { LocalPromptConfig } from "@langwatch/experiment-contract";
import { outputsSchema, type PromptConfigFormValues } from "@langwatch/prompt-contract";

import { buildDefaultFormValues } from "../../prompt-form.ts";

type ConfigData = PromptConfigFormValues["version"]["configData"];

const normalizeOutputs = (outputs: LocalPromptConfig["outputs"]): ConfigData["outputs"] =>
  outputs.map(({ json_schema, ...rest }) => {
    const parsed = outputsSchema.shape.json_schema.safeParse(json_schema);
    return parsed.success && parsed.data ? { ...rest, json_schema: parsed.data } : rest;
  });

/**
 * Builds form values seeded with a caller-supplied config, padded with
 * defaults for missing fields. Needed since the watch subscription fires
 * synchronously on first render, or bare defaults clobber local edits (#3155).
 */
export const localConfigToFormValues = (
  local: LocalPromptConfig | undefined,
): PromptConfigFormValues => {
  if (!local) return buildDefaultFormValues();

  return buildDefaultFormValues({
    version: {
      configData: {
        llm: local.llm,
        messages: local.messages,
        inputs: local.inputs,
        outputs: normalizeOutputs(local.outputs),
      },
    },
  });
};
