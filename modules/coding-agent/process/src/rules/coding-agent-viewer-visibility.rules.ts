/**
 * What a project's resolved protections let one viewer read of its coding-agent sessions.
 * @see modules/coding-agent/specs/coding-agent-restricted-attributes.feature
 */
import { createAttributeNameMatcher } from "@langwatch/data-privacy-contract";
import type { Protections } from "@langwatch/trace-contract";

import {
  type IsAttributeRestricted,
  isFieldRestricted,
} from "./coding-agent-restricted-fields.rules.ts";

/** What one viewer may see of one project. */
export type CodingAgentViewerVisibility = Readonly<{
  /** A generated title travels under content visibility, and under the rules on its attribute. */
  canReadTitles: boolean;
  canSeeCosts: boolean;
  isRestricted: IsAttributeRestricted;
  /** The rules could not be read, so everything a rule can hide is hidden for now. */
  hasUnreadRules: boolean;
}>;

/** What the resolved protections let a viewer read of a session. */
export function visibilityOf(protections: Protections): CodingAgentViewerVisibility {
  const isRestricted = createAttributeNameMatcher(
    (protections.hiddenAttributes ?? []).map(({ pattern }) => pattern),
  );
  return {
    canReadTitles:
      protections.canSeeCapturedInput === true &&
      protections.canSeeCapturedOutput === true &&
      !isFieldRestricted({ field: "title", isRestricted }),
    canSeeCosts: protections.canSeeCosts === true,
    isRestricted,
    hasUnreadRules: protections.policyUnresolved === true,
  };
}
