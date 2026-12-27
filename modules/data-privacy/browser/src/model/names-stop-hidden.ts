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
import { awaitsAcceptance, type ModelAcceptance } from "./pii-redaction-level-offer.ts";
import type { PrivacyStrictCredits } from "./strict-credits.ts";

const NAMES_STOP_HIDDEN = "Names and places in new traces will no longer be hidden.";
export const NAMES_BACK_NEEDS_PRICE = `${NAMES_STOP_HIDDEN} To hide them again, an organization admin has to accept the model's price first.`;
export const NAMES_BACK_NEEDS_CREDITS = `${NAMES_STOP_HIDDEN} To hide them again, your organization needs credits or a paid plan first.`;

/** What hiding names again would need; null where the way back is open. */
export function namesBackNote({
  acceptance,
  credits,
}: {
  acceptance: ModelAcceptance;
  credits: PrivacyStrictCredits;
}): string | null {
  if (awaitsAcceptance(acceptance)) return NAMES_BACK_NEEDS_PRICE;
  return acceptance === "accepted" && credits.kind === "empty" ? NAMES_BACK_NEEDS_CREDITS : null;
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

function inheritedPii({ rule, snapshot }: { rule: DataPrivacyRule; snapshot: Baselines }) {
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
