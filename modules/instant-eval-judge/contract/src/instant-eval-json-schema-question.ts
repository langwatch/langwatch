/**
 * The question a decision backend is asked: the caller's instructions, then the one field the
 * answer fills, which way round it goes, and every word the caller wrote on any field. A
 * decision model never sees the schema, so a word left out here is a word nobody read.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  JsonSchemaField,
  JsonSchemaFields,
  JsonSchemaWords,
} from "./instant-eval-json-schema-fields.ts";
import type { InstantEvalQuestion } from "./instant-eval-judge.api.ts";

export function jsonSchemaQuestionOf({
  root,
  verdict,
  questionId,
  instructions,
}: {
  root: JsonSchemaFields;
  verdict: JsonSchemaField;
  questionId: string;
  instructions: string;
}): InstantEvalQuestion {
  const { name, shape, words } = verdict;
  const quoted = JSON.stringify(name);
  const isChoice = shape.kind === "choices";
  const others = root.fields.filter((field) => field !== verdict);
  const text = [
    instructions,
    `Give the value of the field ${quoted}, ${isChoice ? "one of the choices" : "true or false"}. ` +
      "Where the instructions above and the description of the field differ, the description holds.",
    ...linesOf({ words: root.words, ownName: name, subject: "the whole answer" }),
    ...others.flatMap((field) => [...constantLines(field), ...fieldLines(field)]),
    ...fieldLines(verdict),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  if (isChoice) {
    const options = shape.options.map((option) => ({ name: option, description: option }));
    return { id: questionId, kind: "category", instructions: text, options };
  }
  const side = (value: boolean) =>
    `${quoted} is ${value}. About this field: ${words.description.trim()}`;
  return {
    id: questionId,
    kind: "boolean",
    instructions: text,
    criteria: [side(true), side(false)],
  };
}

/** A constant's value, written or not, so two metrics are never asked alike. */
function constantLines({ name, shape, isRequired }: JsonSchemaField): string[] {
  if (shape.kind !== "constant") return [];
  const value = JSON.stringify(shape.value);
  const quoted = JSON.stringify(name);
  return [
    isRequired
      ? `The answer also says ${quoted}: ${value}`
      : `The field ${quoted} can only be ${value}`,
  ];
}

const fieldLines = ({ name, words }: JsonSchemaField): string[] =>
  linesOf({ words, ownName: name, subject: `the field ${JSON.stringify(name)}` });

/** The title, when it says more than the name it stands for, and the description, verbatim. */
function linesOf({
  words: { title, description },
  ownName,
  subject,
}: {
  words: JsonSchemaWords;
  ownName: string;
  subject: string;
}): string[] {
  const isTelling = title !== "" && squash(title) !== squash(ownName);
  return [
    ...(isTelling ? [`Title of ${subject}: ${title}`] : []),
    ...(description === "" ? [] : [`About ${subject}: ${description}`]),
  ];
}

const squash = (text: string): string => text.toLowerCase().replace(/[\s_]+/g, "");
