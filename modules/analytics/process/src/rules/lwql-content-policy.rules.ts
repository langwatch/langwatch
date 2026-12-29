/**
 * What a project's data privacy policy hides from one LangWatchQL reader, beyond input and output.
 * @see specs/lwql/api.feature
 * @see specs/lwql/restricted-attributes.feature
 */
import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import {
  compileAttributePattern,
  restrictedAttributeRules,
  type EffectiveRestriction,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { attributePatternsCovered } from "@langwatch/trace-contract";

/** Hidden while the policy cannot be read: named, as an unnamed category reads as visible. */
export const UNREADABLE_POLICY_CATEGORIES = {
  tools: { canSee: false },
  restricted: { canSee: false },
} as const;

/** What the policy may hide from a LangWatchQL caller: its content gates, each attribute rule. */
export function restrictionsOf(policy: ResolvedDataPrivacy): EffectiveRestriction[] {
  const { input, output, system, tools } = policy.categories;
  return [input, output, system, tools, ...restrictedAttributeRules(policy)];
}

/** Every attribute, for a caller whose policy could not be read. */
export const EVERY_ATTRIBUTE = ["*"];

/** The custom attributes the policy restricts from a reader, absent when it hides none. */
function hiddenAttributesOf({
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

/**
 * What the policy shows a reader beyond input and output. `restricted` follows the attributes
 * hidden from this very reader, so the two gates on a correction's patch always agree.
 */
export function beyondInputAndOutput({
  policy,
  canSee,
}: {
  policy: ResolvedDataPrivacy;
  canSee: (restriction: EffectiveRestriction) => boolean;
}): Pick<LangWatchQLProtections, "contentCategories" | "hiddenAttributes"> {
  const { system, tools } = policy.categories;
  const hidden = hiddenAttributesOf({ policy, canSee });
  const seesRestricted = canSee(system) && hidden.hiddenAttributes === undefined;
  return {
    contentCategories: {
      tools: { canSee: canSee(tools) },
      restricted: { canSee: seesRestricted },
    },
    ...hidden,
  };
}
