/**
 * The yes or no question language detection asks a decision model (ADR-286). True is the wrong
 * language, so a run that answers true fails.
 * @see modules/evaluation/specs/language-detection.feature
 */
import { DETECTION_LANGUAGES } from "./evaluators.native.ts";

type DetectionLanguage = (typeof DETECTION_LANGUAGES)[number];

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

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

function languageNameOf(code: DetectionLanguage): string {
  return languageNames.of(code.toLowerCase()) ?? code;
}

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

function expectedLanguageOf(value: unknown): DetectionLanguage | undefined {
  return DETECTION_LANGUAGES.find((code) => code === value);
}

/** What the settings ask, and the fields the question reads. */
export type LanguageDetectionQuestion = Readonly<{
  prompt: string;
  reads: readonly ("input" | "output")[];
}>;

/**
 * The question a language detection evaluator's settings ask. "Output matches a language" with no
 * language named compares with the input, since there is nothing else to compare with.
 */
export function languageDetectionQuestionOf(settings: unknown): LanguageDetectionQuestion {
  const { check_for: checkFor, expected_language: expected } = (settings ?? {}) as Record<
    string,
    unknown
  >;
  const language = expectedLanguageOf(expected);
  if (language === undefined) return { prompt: RIGHT_LANGUAGE_PROMPT, reads: ["input", "output"] };
  const name = languageNameOf(language);
  return checkFor === "output_matches_language"
    ? { prompt: expectedLanguagePrompt(name), reads: ["output"] }
    : { prompt: sharedExpectedLanguagePrompt(name), reads: ["input", "output"] };
}
