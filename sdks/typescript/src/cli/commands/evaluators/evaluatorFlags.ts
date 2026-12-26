/** The flags `evaluator create` and `evaluator update` share, refused before any request is sent. */
import { readFileSync } from "node:fs";

import type { CreateEvaluatorBody } from "@/client-sdk/services/evaluators";

import { commandValidationError, reportCommandError } from "../../utils/errorOutput";

export type DecisionAsks = NonNullable<CreateEvaluatorBody["decisionAsks"]>;

/** Fails the command with a validation error before any network call. */
export const refuse = (message: string, fields: string[]): never => {
  reportCommandError({ error: commandValidationError(message, { fields }) });
  process.exit(1);
};

/** A flag holding one JSON object. */
export const readJsonObject = (value: string, flag: string, field: string) => {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(value);
  } catch {
    // Refused below with every other value that is not an object.
    void 0;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return refuse(`${flag} must be a JSON object`, [field]);
  }
  return parsed as Record<string, unknown>;
};

/** The extra questions and reasons of a decision model judge; LangWatch checks what they hold. */
export const readDecisionAsks = (value: string): DecisionAsks =>
  readJsonObject(value, "--decision-asks", "decisionAsks") as DecisionAsks;

/** `name` or `name:type`, the type defaulting to `str` as the editor's does. */
const parseCodeInput = (spec: string): { identifier: string; type: string } => {
  const parts = spec.split(":").map((part) => part.trim());
  const [identifier = "", type = "str"] = parts;
  if (parts.length > 2 || !identifier || !type) {
    refuse(`--input "${spec}" must be name or name:type`, ["input"]);
  }
  return { identifier, type };
};

export const readCodeInputs = (specs: string[] | undefined) => (specs ?? []).map(parseCodeInput);

/** The program of a code evaluator, from the file the flag names. */
export const readCodeFile = (path: string): string => {
  let code = "";
  try {
    code = readFileSync(path, "utf8");
  } catch {
    refuse(`Could not read the code file "${path}"`, ["code"]);
  }
  if (!code.trim()) refuse(`The code file "${path}" is empty`, ["code"]);
  return code;
};
