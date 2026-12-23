/**
 * The OpenAI Decisions wire on LangWatch models: a request read into judge questions, and the
 * judge's verdicts written back as Decisions answers. Unknown fields, score questions and end
 * users are refused, never dropped. Spec: specs/ai-gateway/decisions-endpoint.feature.
 */
import type {
  InstantEvalQuestion,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

const choiceValueSchema = z.union([z.string(), z.number(), z.boolean()]);
type ChoiceValue = z.infer<typeof choiceValueSchema>;

const decisionsHeadSchema = z.object({
  model: z.string().min(1),
  input: z.string().min(1),
  questions: z.array(z.unknown()).min(1),
  stream: z.boolean().optional(),
});

const predicateSchema = z.object({
  type: z.literal("predicate"),
  name: z.string().min(1),
  instructions: z.string().min(1),
});

const choiceSchema = z.object({
  type: z.literal("choice"),
  name: z.string().min(1),
  instructions: z.string().min(1),
  choices: z
    .array(z.object({ value: choiceValueSchema, description: z.string().optional() }))
    .min(2),
});

const decisionsQuestionSchema = z.discriminatedUnion("type", [predicateSchema, choiceSchema]);
export type DecisionsQuestion = z.infer<typeof decisionsQuestionSchema>;

const DECISIONS_FIELDS = new Set(["model", "input", "questions", "stream", "safety_identifier"]);
const QUESTION_FIELDS: Readonly<Record<DecisionsQuestion["type"], ReadonlySet<string>>> = {
  predicate: new Set(["type", "name", "instructions"]),
  choice: new Set(["type", "name", "instructions", "choices"]),
};
const CHOICE_FIELDS = new Set(["value", "description"]);

/** A refusal before any charge: always a 400, by code. */
export type DecisionsWireRefusal = Readonly<{ code: string; message: string }>;

export type CheckedDecisionsWire =
  | Readonly<{ outcome: "refused"; refusal: DecisionsWireRefusal }>
  | Readonly<{
      outcome: "valid";
      model: string;
      input: string;
      questions: readonly DecisionsQuestion[];
    }>;

/** One answer on the Decisions wire. */
export type DecisionsAnswer =
  | Readonly<{ type: "predicate"; name: string; probability: number }>
  | Readonly<{
      type: "choice";
      name: string;
      choice: ChoiceValue;
      probabilities: readonly Readonly<{ value: ChoiceValue; probability: number }>[];
    }>
  | Readonly<{ type: "refusal"; name: string }>;

type Refused = Readonly<{ outcome: "refused"; refusal: DecisionsWireRefusal }>;
type CheckedQuestion = Refused | Readonly<{ outcome: "valid"; question: DecisionsQuestion }>;

const refused = (code: string, message: string): Refused => ({
  outcome: "refused",
  refusal: { code, message },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The paths of the fields a Decisions object carries that LangWatch models do not take. */
const unknownFieldsOf = ({
  value,
  known,
  path,
}: {
  value: unknown;
  known: ReadonlySet<string>;
  path: string;
}): string[] =>
  isRecord(value) ? Object.keys(value).flatMap((key) => (known.has(key) ? [] : [path + key])) : [];

function unknownField(path: string): Refused {
  return refused(
    "unsupported_parameter",
    `"${path}" is not a Decisions field LangWatch models take`,
  );
}

/** One question's unknown fields, its own and its choices'. */
function unknownQuestionFieldsOf({
  question,
  type,
  at,
}: {
  question: Record<string, unknown>;
  type: DecisionsQuestion["type"];
  at: number;
}): string[] {
  const own = unknownFieldsOf({
    value: question,
    known: QUESTION_FIELDS[type],
    path: `questions[${at}].`,
  });
  const choices = Array.isArray(question.choices) ? question.choices : [];
  const ofChoices = choices.flatMap((choice, index) =>
    unknownFieldsOf({
      value: choice,
      known: CHOICE_FIELDS,
      path: `questions[${at}].choices[${index}].`,
    }),
  );
  return [...own, ...ofChoices];
}

/** One question as the caller sent it, or the refusal it earns. */
function checkQuestion({ question, at }: { question: unknown; at: number }): CheckedQuestion {
  if (!isRecord(question)) return refused("invalid_request", `questions[${at}] is not an object`);
  const { type, name } = question;
  if (type === "score") {
    const named = typeof name === "string" ? `"${name}"` : `questions[${at}]`;
    return refused(
      "operation_unsupported",
      `score question ${named} is not answered by LangWatch models yet`,
    );
  }
  if (type !== "predicate" && type !== "choice") {
    return refused(
      "invalid_request",
      `question type "${String(type)}" is not a Decisions question type`,
    );
  }
  const [extra] = unknownQuestionFieldsOf({ question, type, at });
  if (extra !== undefined) return unknownField(extra);
  const parsed = decisionsQuestionSchema.safeParse(question);
  if (parsed.success) return { outcome: "valid", question: parsed.data };
  const needs =
    type === "choice" ? "a name, instructions and at least two choices" : "a name and instructions";
  return refused("invalid_request", `${type} question questions[${at}] needs ${needs}`);
}

/** The names of the choice questions whose values collide once written as option names. */
function collidingChoiceNamesOf(questions: readonly DecisionsQuestion[]): string[] {
  return questions.flatMap((question) => {
    if (question.type !== "choice") return [];
    const names = question.choices.map(({ value }) => String(value));
    return new Set(names).size === names.length ? [] : [question.name];
  });
}

/** The question names asked more than once, in one pass. */
function repeatedNamesOf(questions: readonly DecisionsQuestion[]): string[] {
  const seen = new Set<string>();
  return questions.flatMap(({ name }) => {
    if (seen.has(name)) return [name];
    seen.add(name);
    return [];
  });
}

/** A key the judge's wire writes into a plain object and so silently drops. */
const UNCARRIED_KEY = "__proto__";

/** The questions whose name or a choice value the judge's wire cannot carry. */
function uncarriedNamesOf(questions: readonly DecisionsQuestion[]): string[] {
  return questions.flatMap((question) => {
    const keys =
      question.type === "choice" ? question.choices.map(({ value }) => String(value)) : [];
    return [question.name, ...keys].includes(UNCARRIED_KEY) ? [question.name] : [];
  });
}

/** The questions' own checks, then the checks across them. */
function checkQuestions({
  model,
  input,
  questions,
}: {
  model: string;
  input: string;
  questions: readonly unknown[];
}): CheckedDecisionsWire {
  const checked: DecisionsQuestion[] = [];
  for (const [at, question] of questions.entries()) {
    const one = checkQuestion({ question, at });
    if (one.outcome === "refused") return one;
    checked.push(one.question);
  }
  const [uncarried] = uncarriedNamesOf(checked);
  if (uncarried !== undefined) {
    return refused(
      "invalid_request",
      `question "${uncarried}" uses ${UNCARRIED_KEY} as a name or value, which LangWatch models cannot carry`,
    );
  }
  const [repeated] = repeatedNamesOf(checked);
  if (repeated !== undefined) {
    return refused("invalid_request", `question name "${repeated}" is asked more than once`);
  }
  const [colliding] = collidingChoiceNamesOf(checked);
  if (colliding !== undefined) {
    return refused(
      "invalid_request",
      `choice question "${colliding}" has values that read the same as text`,
    );
  }
  return { outcome: "valid", model, input, questions: checked };
}

/** A Decisions body LangWatch models may answer, or the refusal it earns before any charge. */
export function checkDecisionsWire(payload: unknown): CheckedDecisionsWire {
  if (!isRecord(payload)) return refused("invalid_request", "a Decisions call is a JSON object");
  const [extra] = unknownFieldsOf({ value: payload, known: DECISIONS_FIELDS, path: "" });
  if (extra !== undefined) return unknownField(extra);
  if (payload.safety_identifier !== undefined) {
    return refused(
      "unsupported_parameter",
      "LangWatch models do not attribute calls to an end user yet. Send the call without safety_identifier",
    );
  }
  const head = decisionsHeadSchema.safeParse(payload);
  if (!head.success) {
    return refused(
      "invalid_request",
      "a Decisions call needs a model, an input and at least one question",
    );
  }
  if (head.data.stream) return refused("operation_unsupported", "Decisions does not stream");
  const { model, input, questions } = head.data;
  return checkQuestions({ model, input, questions });
}

/** The judge's question for each Decisions question; an option's name is its value as text. */
export function judgeQuestionsOfDecisions(
  questions: readonly DecisionsQuestion[],
): InstantEvalQuestion[] {
  return questions.map((question) =>
    question.type === "predicate"
      ? { id: question.name, kind: "boolean", instructions: question.instructions }
      : {
          id: question.name,
          kind: "category",
          instructions: question.instructions,
          options: question.choices.map(({ value, description }) => ({
            name: String(value),
            description: description ?? String(value),
          })),
        },
  );
}

/** One Decisions answer per question, in the order asked; one the judge left open is a refusal. */
export function decisionsAnswersOf({
  questions,
  verdicts,
}: {
  questions: readonly DecisionsQuestion[];
  verdicts: readonly InstantEvalVerdict[];
}): DecisionsAnswer[] {
  return questions.map((question) => {
    const verdict = verdicts.find(({ questionId }) => questionId === question.name);
    if (question.type === "predicate") {
      return verdict?.probability === undefined
        ? { type: "refusal", name: question.name }
        : { type: "predicate", name: question.name, probability: verdict.probability };
    }
    const chosen = question.choices.find(({ value }) => String(value) === verdict?.label);
    if (!chosen) return { type: "refusal", name: question.name };
    return {
      type: "choice",
      name: question.name,
      choice: chosen.value,
      probabilities: question.choices.map(({ value }) => ({
        value,
        probability: ownProbabilityOf({ verdict, value: String(value) }),
      })),
    };
  });
}

/**
 * The judge's probability for one value, never an inherited key. With no probabilities at all,
 * the chosen value reads 1 and the rest 0; a value the judge left out of its map reads 0.
 */
function ownProbabilityOf({
  verdict,
  value,
}: {
  verdict: InstantEvalVerdict | undefined;
  value: string;
}): number {
  const probabilities = verdict?.probabilities ?? {};
  if (Object.keys(probabilities).length === 0) return value === verdict?.label ? 1 : 0;
  if (!Object.hasOwn(probabilities, value)) return 0;
  return probabilities[value] ?? 0;
}
