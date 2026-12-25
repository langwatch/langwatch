/**
 * The yes or no question a "lingua/language_detection" check asks as a judge (ADR-286). True is
 * the wrong language, so a run that answers true fails.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */

/** The answers that fail the question. */
export const LANGUAGE_DETECTION_FAIL_ON = ["true"] as const;

const LOOKALIKES =
  "Danish and Norwegian, or Spanish and Portuguese, look alike but are different languages.";
const NOT_COUNTED =
  "Names, titles, code, quotes and single words in another language do not count.";

/** The reply is in the language of the person's last message. */
export const RIGHT_LANGUAGE_PROMPT = `Read the person's message {{input}} and the agent's reply {{output}}.
The right language is the one of the person's last message, unless the person asks for a reply, a text or a translation in another language: then that one is right.
Answer true if the reply, or a whole sentence of it, is not in the right language. ${LOOKALIKES}
Answer false if the reply is in the right language. ${NOT_COUNTED}`;

const languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

function expectedLanguagePrompt(language: string): string {
  return `Read the agent's reply {{output}}. The right language is ${language}.
Answer true if the reply, or a whole sentence of it, is not in ${language}. ${LOOKALIKES}
Answer false if the reply is in ${language}. ${NOT_COUNTED}`;
}

function sharedExpectedLanguagePrompt(language: string): string {
  return `Read the person's message {{input}} and the agent's reply {{output}}. The right language is ${language}, for both.
Answer true if the message or the reply, or a whole sentence of either, is not in ${language}. ${LOOKALIKES}
Answer false if the message and the reply are both in ${language}. ${NOT_COUNTED}`;
}

/** The English name of the ISO 639-1 code the settings carry: one, or none for no language. */
function expectedLanguages(value: unknown): string[] {
  if (typeof value !== "string" || !/^[a-z]{2}$/i.test(value)) return [];
  const name = languageNames.of(value.toLowerCase());
  return name ? [name] : [];
}

/**
 * The question the check's settings ask. "Output matches a language" with no language named
 * compares with the input, since there is nothing else to compare with.
 */
export function languageDetectionPromptOf(settings: unknown): string {
  const { check_for: checkFor, expected_language: expected } = (settings ?? {}) as Record<
    string,
    unknown
  >;
  const [language] = expectedLanguages(expected);
  if (language === undefined) return RIGHT_LANGUAGE_PROMPT;
  return checkFor === "output_matches_language"
    ? expectedLanguagePrompt(language)
    : sharedExpectedLanguagePrompt(language);
}
