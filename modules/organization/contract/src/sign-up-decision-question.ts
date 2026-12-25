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
 * pinned EU Claude model, so moving the pin is a key edit, not a deploy (ADR-223).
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
  /** Optional: what a `sign-in` line is worth, asked only when the text carries one (v24). */
  googleSignIn?: string;
}>;

/** A prompt's text read as the question's words, or why it cannot be; never quotes the text. */
export type ParsedSignUpDecisionPrompt =
  | Readonly<{ kind: "prompt"; prompt: SignUpDecisionPrompt }>
  | Readonly<{ kind: "invalid"; reason: string }>;

/**
 * Reads the prompt's text, JSON `{ instructions, options, googleSignIn? }`, at the edge.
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
  if (!isRecord(json) || !hasOnlyKeys(json, ["instructions", "options", "googleSignIn"])) {
    return invalid("the prompt must hold only instructions, options and googleSignIn");
  }
  const instructions = trimmedText(json.instructions);
  if (!instructions) return invalid("instructions must be non-empty text");
  const googleSignIn = trimmedText(json.googleSignIn);
  if (json.googleSignIn !== undefined && !googleSignIn) {
    return invalid("googleSignIn must be non-empty text or absent");
  }
  if (!Array.isArray(json.options)) return invalid("options must be a list");
  const options = optionsOf({ list: json.options });
  if (typeof options === "string") return invalid(options);
  return {
    kind: "prompt",
    prompt: { instructions, options, ...(googleSignIn && { googleSignIn }) },
  };
}

/** The one category question the classifier is asked, in the prompt's words. */
export type SignUpDecisionQuestion = Readonly<{
  id: typeof SIGN_UP_DECISION_QUESTION_ID;
  kind: "category";
  instructions: string;
  options: readonly Readonly<{ name: string; description: string }>[];
  googleSignIn?: string;
}>;

export function signUpDecisionQuestionOf({
  prompt,
}: {
  prompt: SignUpDecisionPrompt;
}): SignUpDecisionQuestion {
  return {
    id: SIGN_UP_DECISION_QUESTION_ID,
    kind: "category",
    ...prompt,
  };
}

/** The words one sign-up is asked in: the `googleSignIn` part joins only a Google account's. */
export function signUpDecisionWordsFor<T extends { instructions: string; googleSignIn?: string }>({
  words,
  googleAccount,
}: {
  words: T;
  googleAccount: SignUpGoogleAccount | null | undefined;
}): Omit<T, "googleSignIn"> {
  const { googleSignIn, ...asked } = words;
  if (!googleAccount || !googleSignIn) return asked;
  return { ...asked, instructions: `${words.instructions} ${googleSignIn}` };
}

export type SignUpDecisionSubject = Readonly<{
  /** Where the account is being written: social, passkey, email, existing or company. */
  door: string;
  email: string;
  name?: string | null;
  /** Only when a company is being created or renamed. */
  companyName?: string | null;
  /** The Google account behind the sign-up; none when the person came in another way. */
  googleAccount?: SignUpGoogleAccount | null;
}>;

/** Google's own word on the account, never typed: its Workspace domain, when it names one. */
export type SignUpGoogleAccount = Readonly<{ hostedDomain: string | null }>;

/**
 * One line per field, each capped and on one line, so a typed value cannot add a field. The
 * `sign-in` line is ours and only there for a Google account; what it is worth is the prompt's.
 */
export function signUpDecisionTextOf({
  door,
  email,
  name,
  companyName,
  googleAccount,
}: SignUpDecisionSubject): string {
  const lines = [
    "A new LangWatch sign-up, as typed:",
    `door: ${fieldOf({ value: door })}`,
    `email: ${fieldOf({ value: email })}`,
    `name: ${fieldOf({ value: name }) || "(none)"}`,
  ];
  const company = fieldOf({ value: companyName });
  if (company) lines.push(`company: ${company}`);
  if (googleAccount) lines.push(`sign-in: ${googleSignInOf({ email, googleAccount })}`);
  return lines.join("\n");
}

/** The tool the model must answer with, and the most tokens its answer may take. */
export const SIGN_UP_DECISION_TOOL_NAME = "answer";
const SIGN_UP_DECISION_MAX_TOKENS = 200;

/**
 * The Messages body sent to the gateway's `/v1/messages` (ADR-223 v23): the prompt's words as the
 * system text, the sign-up's text as the one user turn, and a forced `answer` tool. The bands
 * rest on the eval of this body, so its words change only with a new eval run.
 */
export function signUpDecisionMessagesBodyOf({
  model,
  prompt,
  text,
}: {
  model: string;
  prompt: SignUpDecisionPrompt;
  text: string;
}): Record<string, unknown> {
  const options = prompt.options.map(({ name, description }) => `- ${name}: ${description}`);
  return {
    model,
    max_tokens: SIGN_UP_DECISION_MAX_TOKENS,
    system: `${prompt.instructions}\n\nOptions:\n${options.join("\n")}\n\nAnswer with the answer tool.`,
    messages: [{ role: "user", content: text }],
    tools: [
      {
        name: SIGN_UP_DECISION_TOOL_NAME,
        description: "Record the decision on this sign-up.",
        input_schema: {
          type: "object",
          properties: {
            label: { type: "string", enum: [...SIGN_UP_DECISION_OPTION_NAMES] },
            refuse_probability: {
              type: "number",
              minimum: 0,
              maximum: 100,
              description: "0 to 100: how likely this sign-up should be refused",
            },
          },
          required: ["label", "refuse_probability"],
        },
      },
    ],
    tool_choice: { type: "tool", name: SIGN_UP_DECISION_TOOL_NAME },
  };
}

/** What a Messages answer says: the refuse probability from 0 to 1, or no usable answer. */
export type SignUpDecisionToolAnswer =
  | Readonly<{ kind: "answered"; refuseProbability: number }>
  | Readonly<{ kind: "no_answer" }>;

/**
 * Reads the `answer` tool call's `refuse_probability`, a percentage from 0 to 100. A label the
 * bands contradict (refuse below the allow band, allow past the refuse band) is no answer: the
 * number is on another scale, as 0.92 meant as 92%, and would otherwise read as allow.
 */
export function signUpDecisionToolAnswerOf({ body }: { body: unknown }): SignUpDecisionToolAnswer {
  const noAnswer = { kind: "no_answer" } as const;
  if (!isRecord(body) || !Array.isArray(body.content)) return noAnswer;
  const call = body.content.find(
    (block: unknown) =>
      isRecord(block) && block.type === "tool_use" && block.name === SIGN_UP_DECISION_TOOL_NAME,
  );
  if (!isRecord(call) || !isRecord(call.input)) return noAnswer;
  const { label, refuse_probability: value } = call.input;
  if (!SIGN_UP_DECISION_OPTION_NAMES.some((name) => name === label)) return noAnswer;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    return noAnswer;
  }
  const refuseProbability = value / 100;
  const banded = signUpDecisionAnswerOf({ refuseProbability });
  if (banded !== "unsure" && banded !== label) return noAnswer;
  return { kind: "answered", refuseProbability };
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

function googleSignInOf({
  email,
  googleAccount,
}: {
  email: string;
  googleAccount: SignUpGoogleAccount;
}): string {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return googleAccount.hostedDomain?.toLowerCase() === domain
    ? "Google Workspace account on the email's own domain"
    : "Google account";
}

function fieldOf({ value }: { value: string | null | undefined }): string {
  if (!value) return "";
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, SIGN_UP_DECISION_INPUT_CAP);
}

/** The prompt's two options, or why they cannot be read. */
function optionsOf({ list }: { list: unknown[] }): SignUpDecisionPrompt["options"] | string {
  const options: { name: SignUpDecisionOption; description: string }[] = [];
  for (const [index, option] of list.entries()) {
    if (!isRecord(option) || !hasOnlyKeys(option, ["name", "description"])) {
      return `options.${index} must hold only a name and a description`;
    }
    const name = SIGN_UP_DECISION_OPTION_NAMES.find((known) => known === option.name);
    const description = trimmedText(option.description);
    if (!name || !description) {
      return `options.${index} must name allow or refuse and describe it`;
    }
    options.push({ name, description });
  }
  const names = new Set(options.map(({ name }) => name));
  if (options.length !== SIGN_UP_DECISION_OPTION_NAMES.length || names.size !== options.length) {
    return "options must be exactly allow and refuse";
  }
  return options;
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
