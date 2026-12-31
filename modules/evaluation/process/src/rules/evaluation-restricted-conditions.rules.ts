/**
 * Refuses an online evaluation's conditions that would tell a member what a data-privacy rule
 * restricts from them.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import {
  findPreconditionRunProblems,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import { createAttributeNameMatcher, patternReachesInside } from "@langwatch/data-privacy-contract";
import {
  type CheckPrecondition,
  type CheckPreconditions,
  DataPrivacyRulesUnavailableError,
  filterFieldAttributes,
  TraceAttributeValuesWithheldError,
} from "@langwatch/trace-contract";

/** What decides whether a member may learn which traces meet a condition. */
export type ConditionProtections = Pick<
  LangWatchQLProtections,
  "hiddenAttributes" | "isContentPolicyUnreadable"
>;

/**
 * Every attribute a condition reads. Custom metadata is also matched under its key without the
 * record it was written with, so that shorter name counts too.
 */
function attributesOf({ field, key, subkey, value }: CheckPrecondition): string[] {
  const names = filterFieldAttributes({ field, key, subkey, names: [value] });
  const short = key?.replaceAll("·", ".").replace(/^(langwatch\.)?metadata\./, "");
  if (field !== "metadata.value" || !short) return [...names];
  return [...new Set([...names, ...filterFieldAttributes({ field, key: short })])];
}

/**
 * Whether a condition on a whole attribute tells a key hidden inside it. A pattern that starts
 * with a wildcard can reach into any attribute, so equality counts only against a JSON object.
 */
function tellsHiddenKey({
  condition: { field, rule, value },
  attribute,
  hiddenAttributes,
}: {
  condition: CheckPrecondition;
  attribute: string;
  hiddenAttributes: readonly string[];
}): boolean {
  if (field !== "metadata.value") return false;
  const isObject = value.trimStart().startsWith("{");
  return hiddenAttributes.some(
    (pattern) =>
      patternReachesInside({ pattern, attribute }) &&
      (rule !== "is" || isObject || pattern.startsWith(`${attribute}.`)),
  );
}

/**
 * Refuses a condition on an attribute restricted from the viewer: its matches would tell it. A
 * list no run can apply matches no trace, so it tells nothing and is not refused here.
 */
export function refuseRestrictedConditions({
  preconditions,
  protections: { hiddenAttributes = [], isContentPolicyUnreadable },
}: {
  preconditions: CheckPreconditions;
  protections: ConditionProtections;
}): void {
  if (hiddenAttributes.length === 0 || findPreconditionRunProblems(preconditions).length > 0)
    return;
  const isHidden = createAttributeNameMatcher(hiddenAttributes);
  const refused = preconditions.find((condition) =>
    attributesOf(condition).some(
      (attribute) =>
        isHidden(attribute) || tellsHiddenKey({ condition, attribute, hiddenAttributes }),
    ),
  );
  if (!refused) return;
  if (isContentPolicyUnreadable) throw new DataPrivacyRulesUnavailableError();
  throw new TraceAttributeValuesWithheldError(refused.field);
}

/**
 * The kept conditions a test or preview checks, refused before a match is read. A batch item is
 * judged without them, as the runtime judges it (ADR-274).
 */
export function checkedConditionsOf({
  level,
  preconditions = [],
  protections,
}: {
  level: string;
  preconditions: CheckPreconditions | undefined;
  protections: ConditionProtections;
}): CheckPreconditions {
  if (level === "batch") return [];
  refuseRestrictedConditions({ preconditions, protections });
  return preconditions;
}
