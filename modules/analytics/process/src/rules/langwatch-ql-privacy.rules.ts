/**
 * What a resolved data-privacy policy leaves a LangWatchQL reader: captured content, tool calls
 * and the custom attributes it hides from them.
 * @see specs/lwql/restricted-attributes.feature
 */
import type {
  LangWatchQLCatalogueAccess,
  LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import { type Authorization, projectIdsReadBy } from "@langwatch/authorization";
import {
  compileAttributePattern,
  type EffectiveRestriction,
  type ResolvedDataPrivacy,
  restrictedAttributeRules,
} from "@langwatch/data-privacy-contract";
import { attributePatternsCovered } from "@langwatch/trace-contract";

/** Every attribute, for a caller whose policy could not be read. */
const EVERY_ATTRIBUTE = ["*"];

/** Costs are the catalogue's own `cost:view`, held or not. */
function holdsCostView(catalogue: LangWatchQLCatalogueAccess): boolean {
  return catalogue.permissions.includes("cost:view");
}

/** What the policy may hide from a LangWatchQL caller: its content gates, each attribute rule. */
export function restrictionsOf(policy: ResolvedDataPrivacy): EffectiveRestriction[] {
  const { input, output, tools } = policy.categories;
  return [input, output, tools, ...restrictedAttributeRules(policy)];
}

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

/** What a reader keeps while the policy cannot be read: the catalogue, and no content. */
export function protectionsWithoutPolicy({
  catalogue,
}: {
  catalogue: LangWatchQLCatalogueAccess;
}): LangWatchQLProtections {
  return {
    canSeeCosts: holdsCostView(catalogue),
    canSeeCapturedInput: false,
    canSeeCapturedOutput: false,
    // Named, not left out: an unnamed category reads as visible.
    contentCategories: { tools: { canSee: false } },
    hiddenAttributes: EVERY_ATTRIBUTE,
    catalogue,
    isContentPolicyUnreadable: true,
  };
}

/** What the policy leaves a reader, by which of its restrictions they may see. */
export function protectionsUnderPolicy({
  policy,
  canSee,
  catalogue,
}: {
  policy: ResolvedDataPrivacy;
  canSee: (restriction: EffectiveRestriction) => boolean;
  catalogue: LangWatchQLCatalogueAccess;
}): LangWatchQLProtections {
  const { input, output, tools } = policy.categories;
  return {
    canSeeCosts: holdsCostView(catalogue),
    canSeeCapturedInput: canSee(input),
    canSeeCapturedOutput: canSee(output),
    contentCategories: { tools: { canSee: canSee(tools) } },
    ...hiddenAttributesOf({ policy, canSee }),
    catalogue,
  };
}

/**
 * The projects whose policies govern a read: its own, then every one its proof reads in. The
 * documents and feedback doors are proven under `cost:view`, every other under `analytics:view`.
 */
export function policyProjectIdsOf({
  projectId,
  authorization,
}: {
  projectId: string;
  authorization?: Authorization | undefined;
}): string[] {
  if (!authorization) return [projectId];
  return [
    ...new Set([
      projectId,
      ...projectIdsReadBy(authorization, "analytics:view"),
      ...projectIdsReadBy(authorization, "cost:view"),
    ]),
  ];
}
