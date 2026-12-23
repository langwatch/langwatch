/**
 * Which evaluators this particular install can actually run. Moved from the platform app's
 * `server/evaluations/installedEvaluators.ts` unchanged.
 */
import type { EvaluatorUnavailability } from "@langwatch/evaluation-contract";

const LINGUA_ENABLE_ENV_VAR = "LANGWATCH_ENABLE_LINGUA";
const NLP_SERVICE_ENV_VAR = "LANGWATCH_NLP_SERVICE";

/** The environment as this reads it: names to raw values, nothing more. */
export type EvaluatorInstallEnvironment = Readonly<Record<string, string | undefined>>;

function explicitlyDisabled(input: {
  environment: EvaluatorInstallEnvironment;
  variable: string;
}): boolean {
  const raw = input.environment[input.variable]?.trim().toLowerCase();
  if (raw === undefined || raw === "") {
    return false;
  }

  return ["0", "false", "no", "off"].includes(raw);
}

/**
 * Why an evaluator cannot run on this install, or undefined when it can. The PII evaluator runs
 * on the PII model, which data-privacy decides per organization (ADR-213), so it is not here.
 * Language detection runs in the NLP service, so a server with one can run it (ADR-279).
 */
export function findUnavailability(input: {
  evaluatorType: string;
  environment: EvaluatorInstallEnvironment;
}): EvaluatorUnavailability | undefined {
  if (!input.evaluatorType.startsWith("lingua/") || input.environment[NLP_SERVICE_ENV_VAR]) {
    return undefined;
  }
  return findLangevalsLanguageDetectionUnavailability({ environment: input.environment });
}

/** Why langevals cannot run language detection here: its Python package was left out. */
export function findLangevalsLanguageDetectionUnavailability({
  environment,
}: {
  environment: EvaluatorInstallEnvironment;
}): EvaluatorUnavailability | undefined {
  if (!explicitlyDisabled({ environment, variable: LINGUA_ENABLE_ENV_VAR })) return undefined;
  return {
    reason: "Language detection is not installed on this server.",
    howToEnable:
      `Set ${LINGUA_ENABLE_ENV_VAR}=true and restart LangWatch; it downloads about 95MB ` +
      "of language models once.",
  };
}

/**
 * The sentence shown when somebody runs an evaluator this install cannot run. One clause of
 * what happened and one of what to do — the same pair the evaluator picker shows, so the two
 * never tell different stories.
 */
export function unavailableEvaluatorMessage(input: {
  unavailability: EvaluatorUnavailability;
}): string {
  return `${input.unavailability.reason} ${input.unavailability.howToEnable}`;
}
