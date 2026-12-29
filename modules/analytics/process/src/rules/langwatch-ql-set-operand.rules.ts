/**
 * LangWatchQL analytics SQL: what the set of an `IN` test may be written as. One shape check,
 * read by the validator and by the scope rewrite alike.
 * @see specs/lwql/api.feature, scenario: A set membership test names its set with a subquery
 */
import { isNode, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";

/** What an `IN_TABLE_OPERAND` refusal says; the violation's hint carries the remedy. */
export const IN_TABLE_OPERAND_MESSAGE = "The set of an IN test cannot be a plain name.";

/** The set membership tests, by the names `IN` and its variants parse to, lower-cased. */
const SET_MEMBERSHIP_FUNCTIONS: ReadonlySet<string> = new Set([
  "in",
  "notin",
  "globalin",
  "globalnotin",
]);

const SET_TEST_WORDS = new RegExp(`\\b(${[...SET_MEMBERSHIP_FUNCTIONS].join("|")})\\b`, "i");

/** Whether `sql` spells a set test anywhere, so a statement without one skips the parse. */
export function mayHoldSetTest(sql: string): boolean {
  return SET_TEST_WORDS.test(sql);
}

/** What a set may be written as, besides a value parameter or a function over these. */
const SET_OPERAND_TYPES: ReadonlySet<string> = new Set(["Subquery", "Literal"]);

/** Whether a query parameter binds a name rather than a value: `{t:Identifier}`, in any case. */
function bindsIdentifier(parameter: SqlAstNode): boolean {
  const { param_type: paramType } = parameter;
  if (typeof paramType !== "string") return true;
  const normalised = paramType.trim().toLowerCase();
  return normalised === "identifier";
}

/**
 * Whether a set operand holds a plain name, itself or in a function argument; an `Identifier`-typed
 * parameter is one. Names in a lambda's body are not looked at, columns included: the validator's
 * own checks cover them, as its allowlist covers which functions may be called at all.
 */
function holdsPlainName(operand: unknown): boolean {
  if (!isNode(operand)) return true;
  if (operand.type === "QueryParameter") return bindsIdentifier(operand);
  if (operand.type !== "Function") return !SET_OPERAND_TYPES.has(operand.type);
  if (operand.is_lambda_function === true) return false;
  const args = Array.isArray(operand.arguments) ? operand.arguments : [];
  const params = Array.isArray(operand.parameters) ? operand.parameters : [];
  return [...args, ...params].some(holdsPlainName);
}

/**
 * The set operands of a membership test, in operator or function form, that hold a plain name,
 * itself or wrapped in a function. Empty for any other node, and for a set written as a subquery,
 * a literal, a query parameter bound to a value or a function over these and lambdas.
 */
export function findNamedSetOperands(node: SqlAstNode): readonly unknown[] {
  const { name, arguments: args } = node;
  if (node.type !== "Function" || typeof name !== "string" || !Array.isArray(args)) return [];
  const functionName = name.trim().toLowerCase();
  if (!SET_MEMBERSHIP_FUNCTIONS.has(functionName)) return [];
  return args.slice(1).filter(holdsPlainName);
}
