/**
 * The closed set of codes a stored evaluator error message reads as: the causes of the one
 * evaluator failure taxonomy (`@langwatch/evaluation-contract`). A run stores only free text,
 * which may hold trace text or a provider echo, so outside readers get the code alone. A run that
 * stored its cause reads as it; the text decides only for the others.
 */
import {
  EVALUATOR_FAILURE_CAUSE_PATTERNS,
  evaluatorFailureCauseIn,
  evaluatorFailureCauseSchema,
} from "@langwatch/evaluation-contract";

export const EVALUATOR_ERROR_CODE_PATTERNS: readonly (readonly [code: string, pattern: string])[] =
  EVALUATOR_FAILURE_CAUSE_PATTERNS;

/** A message that is already one plain lowercase word or snake_case code, kept as it is. */
export const EVALUATOR_ERROR_PLAIN_CODE_PATTERN = "^[a-z][a-z0-9]*(_[a-z0-9]+)*$";
export const EVALUATOR_ERROR_PLAIN_CODE_MAX_LENGTH = 48;
export const EVALUATOR_ERROR_OTHER_CODE = "other";

/** The stored causes that read as their own code; `evaluator_error` names none. */
const CODED_CAUSES: readonly string[] = evaluatorFailureCauseSchema.options.filter(
  (cause) => cause !== "evaluator_error",
);

/** The code one stored error reads as; the memory twin of the ClickHouse expression. */
export function evaluatorErrorCodeOf(
  message: string | null,
  { reason }: { reason?: string | null | undefined } = {},
): string {
  const cause = evaluatorFailureCauseIn(reason);
  if (cause) return cause === "evaluator_error" ? EVALUATOR_ERROR_OTHER_CODE : cause;
  const text = (message ?? "").replace(/^ +| +$/g, "");
  if (
    text.length <= EVALUATOR_ERROR_PLAIN_CODE_MAX_LENGTH &&
    new RegExp(EVALUATOR_ERROR_PLAIN_CODE_PATTERN).test(text)
  ) {
    return text;
  }
  const lowered = text.toLowerCase();
  for (const [code, pattern] of EVALUATOR_ERROR_CODE_PATTERNS) {
    if (new RegExp(pattern).test(lowered)) return code;
  }
  return EVALUATOR_ERROR_OTHER_CODE;
}

/**
 * The ClickHouse expression over the error `column`, and the `reasonColumn` holding its stored
 * cause, with the same answer as `evaluatorErrorCodeOf`.
 * Patterns and codes travel as query parameters, so no message text leaves ClickHouse.
 */
export function evaluatorErrorCodeSql({
  column,
  reasonColumn,
}: {
  column: string;
  reasonColumn: string;
}): {
  sql: string;
  params: Record<string, string | number | readonly string[]>;
} {
  const params: Record<string, string | number | readonly string[]> = {
    errorCodedCauses: CODED_CAUSES,
    errorUncodedCause: "evaluator_error",
    errorPlainCode: EVALUATOR_ERROR_PLAIN_CODE_PATTERN,
    errorPlainCodeMax: EVALUATOR_ERROR_PLAIN_CODE_MAX_LENGTH,
    errorOtherCode: EVALUATOR_ERROR_OTHER_CODE,
  };
  const text = `trim(BOTH ' ' FROM ifNull(${column}, ''))`;
  const reason = `ifNull(${reasonColumn}, '')`;
  const arms = [
    `${reason} = {errorUncodedCause:String}, {errorOtherCode:String}`,
    `has({errorCodedCauses:Array(String)}, ${reason}), ${reason}`,
    `lengthUTF8(${text}) <= {errorPlainCodeMax:UInt32} AND match(${text}, {errorPlainCode:String}), ${text}`,
  ];
  EVALUATOR_ERROR_CODE_PATTERNS.forEach(([code, pattern], index) => {
    params[`errorPattern${index}`] = pattern;
    params[`errorCode${index}`] = code;
    arms.push(`match(lower(${text}), {errorPattern${index}:String}), {errorCode${index}:String}`);
  });
  return { sql: `multiIf(${arms.join(", ")}, {errorOtherCode:String})`, params };
}
