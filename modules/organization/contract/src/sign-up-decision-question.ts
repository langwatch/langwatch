/**
 * The sign-up question's fixed parts (ADR-223 decision 6): its id, option names, text and bands.
 * Its words live in a versioned prompt, parsed here; production and dev/dogfood/signup-screening
 * both read this file and that prompt.
 */

/** The most of the address, the name or the company name the model is shown. */
export const SIGN_UP_DECISION_INPUT_CAP = 200;

/** Below this probability of `refuse` the answer is allow; set from the eval. */
export const SIGN_UP_MODEL_ALLOW_BELOW = 0.4;
/** At or above this probability of `refuse` the answer is refuse; between the two, unsure. */
export const SIGN_UP_MODEL_REFUSE_AT = 0.75;

/** The versioned prompt holding the question's words, in the project config names. */
export const SIGN_UP_DECISION_PROMPT_HANDLE = "screening/account-question";
/** The tag naming the version the screening asks with; staff move it to change the words. */
export const SIGN_UP_DECISION_PROMPT_TAG = "production";
/** LangWatch Cloud's project holding it, when `SIGN_UP_SCREENING_PROMPT_PROJECT` is unset. */
export const SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT = "project_000000DSIVAmxwH8cIecM6wy2MRk0";

/**
 * The model the screening names on the AI gateway: an alias each screening key maps to its
 * pinned OpenAI model, so moving the pin is a key edit, not a deploy (ADR-223).
 */
export const SIGN_UP_DECISION_GATEWAY_MODEL = "sign-up-screening";

/** The category question's id, as the classifier's verdict names it. */
export const SIGN_UP_DECISION_QUESTION_ID = "sign_up_identity";
/** The two options the prompt must offer, no more and no fewer. */
export const SIGN_UP_DECISION_OPTION_NAMES = ["allow", "refuse"] as const;
export type SignUpDecisionOption = (typeof SIGN_UP_DECISION_OPTION_NAMES)[number];
/** What the bands read a probability as: one of the options, or unsure between them. */
export type SignUpDecisionAnswer = SignUpDecisionOption | "unsure";

/** The prompt's words: the instructions and exactly the allow and refuse options. */
export type SignUpDecisionPrompt = Readonly<{
  instructions: string;
  options: readonly Readonly<{ name: SignUpDecisionOption; description: string }>[];
}>;

/** A prompt's text read as the question's words, or why it cannot be; never quotes the text. */
export type ParsedSignUpDecisionPrompt =
  | Readonly<{ kind: "prompt"; prompt: SignUpDecisionPrompt }>
  | Readonly<{ kind: "invalid"; reason: string }>;

/**
 * Reads the prompt's text, JSON `{ instructions, options: [{ name, description }] }`, at the edge.
 * Checked by hand rather than with Zod: this file keeps no imports, so the eval's offline test,
 * which checks out only this package's sources, can read it (dev/dogfood/signup-screening).
 */
export function parseSignUpDecisionPrompt({ text }: { text: string }): ParsedSignUpDecisionPrompt {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return invalid("the prompt is not JSON");
  }
  if (!isRecord(json) || !hasOnlyKeys(json, ["instructions", "options"])) {
    return invalid("the prompt must be an object holding only instructions and options");
  }
  const instructions = trimmedText(json.instructions);
  if (!instructions) return invalid("instructions must be non-empty text");
  if (!Array.isArray(json.options)) return invalid("options must be a list");
  const options: { name: SignUpDecisionOption; description: string }[] = [];
  for (const [index, option] of json.options.entries()) {
    if (!isRecord(option) || !hasOnlyKeys(option, ["name", "description"])) {
      return invalid(`options.${index} must hold only a name and a description`);
    }
    const name = SIGN_UP_DECISION_OPTION_NAMES.find((known) => known === option.name);
    const description = trimmedText(option.description);
    if (!name || !description) {
      return invalid(`options.${index} must name allow or refuse and describe it`);
    }
    options.push({ name, description });
  }
  const names = new Set(options.map(({ name }) => name));
  if (options.length !== SIGN_UP_DECISION_OPTION_NAMES.length || names.size !== options.length) {
    return invalid("options must be exactly allow and refuse");
  }
  return { kind: "prompt", prompt: { instructions, options } };
}

/** The one category question the classifier is asked, in the prompt's words. */
export type SignUpDecisionQuestion = Readonly<{
  id: typeof SIGN_UP_DECISION_QUESTION_ID;
  kind: "category";
  instructions: string;
  options: readonly Readonly<{ name: string; description: string }>[];
}>;

export function signUpDecisionQuestionOf({
  prompt,
}: {
  prompt: SignUpDecisionPrompt;
}): SignUpDecisionQuestion {
  return {
    id: SIGN_UP_DECISION_QUESTION_ID,
    kind: "category",
    instructions: prompt.instructions,
    options: prompt.options,
  };
}

export type SignUpDecisionSubject = Readonly<{
  /** Where the account is being written: social, passkey, email, existing or company. */
  door: string;
  email: string;
  name?: string | null;
  /** Only when a company is being created or renamed. */
  companyName?: string | null;
}>;

/** One line per field, each capped and on one line, so a typed value cannot add a field. */
export function signUpDecisionTextOf({
  door,
  email,
  name,
  companyName,
}: SignUpDecisionSubject): string {
  const lines = [
    "A new LangWatch sign-up, as typed:",
    `door: ${fieldOf({ value: door })}`,
    `email: ${fieldOf({ value: email })}`,
    `name: ${fieldOf({ value: name }) || "(none)"}`,
  ];
  const company = fieldOf({ value: companyName });
  if (company) lines.push(`company: ${company}`);
  return lines.join("\n");
}

/** The model's answer from its probability of refuse: allow, unsure between the bands, refuse. */
export function signUpDecisionAnswerOf({
  refuseProbability,
  allowBelow = SIGN_UP_MODEL_ALLOW_BELOW,
  refuseAt = SIGN_UP_MODEL_REFUSE_AT,
}: {
  refuseProbability: number;
  allowBelow?: number;
  refuseAt?: number;
}): SignUpDecisionAnswer {
  if (refuseProbability >= refuseAt) return "refuse";
  return refuseProbability < allowBelow ? "allow" : "unsure";
}

function fieldOf({ value }: { value: string | null | undefined }): string {
  if (!value) return "";
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, SIGN_UP_DECISION_INPUT_CAP);
}

function invalid(reason: string): ParsedSignUpDecisionPrompt {
  return { kind: "invalid", reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
