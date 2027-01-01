/**
 * What a resolved data-privacy policy may hide from a LangWatchQL reader, and the custom
 * attributes it does hide from them.
 * @see specs/lwql/restricted-attributes.feature
 */
import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import {
  compileAttributePattern,
  type EffectiveRestriction,
  type ResolvedDataPrivacy,
  restrictedAttributeRules,
} from "@langwatch/data-privacy-contract";
import { attributePatternsCovered } from "@langwatch/trace-contract";

/** What the policy may hide from a LangWatchQL caller: its content gates, each attribute rule. */
export function restrictionsOf(policy: ResolvedDataPrivacy): EffectiveRestriction[] {
  const { input, output, tools } = policy.categories;
  return [input, output, tools, ...restrictedAttributeRules(policy)];
}

/** The custom attributes the policy restricts from a reader, absent when it hides none. */
export function hiddenAttributesOf({
  policy,
  canSee,
}: {
  policy: ResolvedDataPrivacy;
  canSee: (restriction: EffectiveRestriction) => boolean;
}): Pick<LangWatchQLProtections, "hiddenAttributes"> {
  const hidden = restrictedAttributeRules(policy).filter((rule) => !canSee(rule));
  const patterns = hidden.flatMap(({ pattern }) =>
    attributePatternsCovered({ pattern, compile: compileAttributePattern }),
  );
  return hidden.length === 0 ? {} : { hiddenAttributes: [...new Set(patterns)] };
}
