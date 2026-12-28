/**
 * The warning before a rule stops hiding names while hiding them again needs the price or credits.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import {
  type DataPrivacyConfig,
  type DataPrivacyRule,
  type DataPrivacySnapshot,
  hidesNames,
} from "@langwatch/data-privacy-contract";

import { inheritedBaselineForScope, teamBaselineForProject } from "./data-privacy-rule-config.ts";
import {
  awaitsAcceptance,
  type ModelAcceptance,
  type PiiRedactionModelOffer,
} from "./pii-redaction-level-offer.ts";
import type { PrivacyStrictCredits } from "./strict-credits.ts";

const NAMES_STOP_HIDDEN = "Names and places in new traces will no longer be hidden.";
export const NAMES_BACK_NEEDS_PRICE = `${NAMES_STOP_HIDDEN} To hide them again, an organization admin has to accept the model's price first.`;
export const NAMES_BACK_NEEDS_CREDITS = `${NAMES_STOP_HIDDEN} To hide them again, your organization needs credits or a paid plan first.`;
export const NAMES_BACK_NEEDS_PLAN = `${NAMES_STOP_HIDDEN} To hide them again, your organization needs a paid plan first.`;

/** What hiding names again would need; null where the way back is open. */
export function namesBackNote({
  offer,
  acceptance,
  credits,
}: {
  offer: PiiRedactionModelOffer;
  acceptance: ModelAcceptance;
  credits: PrivacyStrictCredits;
}): string | null {
  if (awaitsAcceptance(acceptance)) return NAMES_BACK_NEEDS_PRICE;
  if (credits.kind !== "empty") return null;
  if (acceptance === "accepted") return NAMES_BACK_NEEDS_CREDITS;
  // On Cloud without the model, names are part of a paid plan and credits do not buy them.
  return offer?.kind === "rule-based" && offer.note === "cloud" ? NAMES_BACK_NEEDS_PLAN : null;
}

type Baselines = Pick<
  DataPrivacySnapshot,
  "effectiveTeam" | "effectiveTeams" | "effectiveProjects" | "effectiveOrganization" | "available"
>;

/**
 * Whether `rule` hides names now and would not once its PII settings are `after`; undefined is a
 * deleted rule, or one that inherits. Under an organization that hides names the way back is open.
 */
export function stopsHidingNames({
  rule,
  after,
  snapshot,
}: {
  rule: DataPrivacyRule;
  after: DataPrivacyConfig["pii"];
  snapshot: Baselines;
}): boolean {
  if (!hidesNames(rule.config.pii) || hidesNames(after)) return false;
  if (after === undefined) return !hidesNames(inheritedPii({ rule, snapshot }));
  const isOrganizationRule = rule.scopeType === "ORGANIZATION" && !rule.personalOnly;
  return isOrganizationRule || !hidesNames(snapshot.effectiveOrganization?.pii);
}

type RuleScope = Readonly<{
  scopeType: DataPrivacyRule["scopeType"];
  scopeId: string;
  personalOnly?: boolean | undefined;
}>;

/** The stored rule a save to this scope replaces. */
export function ruleAtScope({
  scope,
  rules,
}: {
  scope: RuleScope;
  rules: readonly DataPrivacyRule[];
}): DataPrivacyRule | undefined {
  return rules.find(
    ({ scopeType, scopeId, personalOnly }) =>
      scopeType === scope.scopeType &&
      scopeId === scope.scopeId &&
      personalOnly === !!scope.personalOnly,
  );
}

/**
 * The PII settings that already apply around a scope and let it hide names without the price: the
 * organization's own, or what a project with no rule of its own inherits.
 */
export function widerPiiOf({
  scope,
  stored,
  snapshot,
}: {
  scope: RuleScope;
  stored: DataPrivacyRule | undefined;
  snapshot: Baselines;
}): DataPrivacyConfig["pii"] {
  if (scope.scopeType === "ORGANIZATION" && !scope.personalOnly) return undefined;
  if (stored || scope.scopeType !== "PROJECT") return snapshot.effectiveOrganization?.pii;
  return inheritedPii({ rule: scope, snapshot });
}

function inheritedPii({ rule, snapshot }: { rule: RuleScope; snapshot: Baselines }) {
  // An organization rule for personal projects leaves the organization's ordinary rule in force.
  if (rule.scopeType === "ORGANIZATION" && rule.personalOnly) {
    return snapshot.effectiveOrganization?.pii;
  }
  return inheritedBaselineForScope({
    scopeType: rule.scopeType,
    effectiveTeam: teamBaselineForProject({
      projectId: rule.scopeType === "PROJECT" ? rule.scopeId : undefined,
      projects: snapshot.available.projects,
      effectiveProjects: snapshot.effectiveProjects,
      effectiveTeams: snapshot.effectiveTeams,
      effectiveTeam: snapshot.effectiveTeam,
    }),
    effectiveOrganization: snapshot.effectiveOrganization,
  }).pii;
}
