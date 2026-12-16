/** What a field may be compared with, and how the comparison is sent. */
import { StaffTraceQueryRefusedError } from "@langwatch/staff-access-contract";

import type { TraceField } from "./trace-field.rules.ts";
import { SERVICE_NAMES } from "./trace-vocabulary.rules.ts";
import { traceQlString, type TraceQlToken } from "./traceql-tokens.rules.ts";

type Compared = Readonly<{ field: TraceField; operator: TraceQlToken; value: TraceQlToken }>;

const EQUALITY = new Set(["=", "!="]);
const REGEX = new Set(["=~", "!~"]);
const ORDERING = new Set([">", "<", ">=", "<="]);
/** Words joined by `.*`, at most three times, and `|` between alternatives. */
const SERVICE_PATTERN =
  /^[a-z0-9-]*(?:\.[*+][a-z0-9-]*){0,3}(?:\|[a-z0-9-]*(?:\.[*+][a-z0-9-]*){0,3}){0,9}$/;

export const isEquality = ({ kind, text }: TraceQlToken): boolean =>
  kind === "operator" && EQUALITY.has(text);

export const isOrdering = ({ kind, text }: TraceQlToken): boolean =>
  kind === "operator" && ORDERING.has(text);

/** @throws {StaffTraceQueryRefusedError} at the token's position */
export function refuseToken({ reason, token }: { reason: string; token: TraceQlToken }): never {
  throw new StaffTraceQueryRefusedError({ reason, position: token.position });
}

export const shortOf = (text: string): string =>
  text.length > 60 ? `${text.slice(0, 60)}…` : text;

/** @throws {StaffTraceQueryRefusedError} for a comparison the field does not take */
export function comparisonOf({ field, operator, value }: Compared): string {
  const isNil = value.kind === "word" && value.text === "nil";
  if (operator.kind !== "operator") {
    refuseToken({ reason: "a field is followed by a comparison", token: operator });
  }
  if (isNil && field.isIntrinsic) {
    refuseToken({ reason: `"${field.name}" is never nil`, token: value });
  }
  if (isNil && operator.text === "!=") return `${field.name} != nil`;
  // Tempo answers only some of the spans without an attribute, so that is not asked.
  if (isNil) refuseToken({ reason: "nil follows != only", token: operator });
  if (field.canTakeRegex && REGEX.has(operator.text)) return patternOf({ field, operator, value });
  return `${field.name} ${operator.text} ${literalOf({ field, operator, value })}`;
}

function literalOf({ field, operator, value }: Compared): string {
  if (field.type === "text") return textLiteralOf({ field, operator, value });
  const isOrdered = field.type !== "status" && isOrdering(operator);
  if (!isEquality(operator) && !isOrdered) {
    refuseToken({ reason: `"${field.name}" does not take ${operator.text}`, token: operator });
  }
  const fits =
    field.type === "status"
      ? value.kind === "word" && field.answer({ value: value.text }) !== undefined
      : value.kind === field.type;
  if (!fits) {
    refuseToken({ reason: `"${field.name}" is compared with a ${field.type}`, token: value });
  }
  return value.text;
}

/** A pattern as the services it names, so Tempo matches no text of the caller's. */
function patternOf({ field, operator, value }: Compared): string {
  assertString({ field, value });
  if (!SERVICE_PATTERN.test(value.text)) {
    refuseToken({ reason: 'a pattern holds lower case words, "-", ".*" and "|"', token: value });
  }
  const pattern = new RegExp(`^(?:${value.text})$`);
  const named = SERVICE_NAMES.filter((service) => pattern.test(service));
  const isMatch = operator.text === "=~";
  if (named.length === 0) return isMatch ? "false" : "true";
  const [sign, join] = isMatch ? ["=", " || "] : ["!=", " && "];
  const compared = named.map((service) => `${field.name} ${sign} ${traceQlString(service)}`);
  return `(${compared.join(join)})`;
}

function textLiteralOf({ field, operator, value }: Compared): string {
  assertString({ field, value });
  if (!isEquality(operator)) {
    refuseToken({ reason: `"${field.name}" does not take ${operator.text}`, token: operator });
  }
  if (field.answer({ value: value.text }) !== value.text) {
    refuseToken({
      reason: `"${field.name}" is compared with a value it can answer`,
      token: value,
    });
  }
  return traceQlString(value.text);
}

/** @throws {StaffTraceQueryRefusedError} for a value that is not a string */
function assertString({ field, value }: Pick<Compared, "field" | "value">): void {
  if (value.kind !== "string") {
    refuseToken({ reason: `"${field.name}" is compared with a string`, token: value });
  }
}
