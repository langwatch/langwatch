import { isDeepStrictEqual } from "node:util";

import type { ConfigData } from "@/client-sdk/services/prompts";
import { extractLiquidVariables } from "@/internal/generated/types/prompt-liquid";

type PromptInputs = ConfigData["inputs"];

/** The inputs the server stores for a pushed file: the sent ones, plus a text one per variable. */
const storedInputs = (sent: ConfigData): NonNullable<PromptInputs> => {
  const inputs = [...(sent.inputs ?? [])];
  for (const text of [sent.prompt, ...(sent.messages ?? []).map(({ content }) => content)]) {
    for (const identifier of extractLiquidVariables(text).inputVariables) {
      if (inputs.some((input) => input.identifier === identifier)) continue;
      inputs.push({ identifier, type: "str" });
    }
  }
  return inputs;
};

/**
 * What a push of the local file would drop from a server prompt, such as an image input. Locking
 * that version as it is would let the next push remove it on the platform. An input that a push
 * would only add is no loss, and a push replaces the outputs as a whole.
 */
export const fieldsLocalFileCannotHold = ({
  sent,
  remote,
}: {
  /** What a push sends for the local file. */
  sent: ConfigData;
  remote: Pick<ConfigData, "inputs" | "outputs">;
}): string[] => {
  const kept = storedInputs(sent);
  const keepsInputs = (remote.inputs ?? []).every((input) =>
    kept.some((candidate) => isDeepStrictEqual(candidate, input)),
  );
  const keepsOutputs = isDeepStrictEqual(sent.outputs, remote.outputs);
  return [...(keepsInputs ? [] : ["inputs"]), ...(keepsOutputs ? [] : ["outputs"])];
};
