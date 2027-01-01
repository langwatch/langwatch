/**
 * The warning before a rule stops hiding names while hiding them again needs a price, credits, a
 * plan or a license.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import {
  type DataPrivacyConfig,
  type DataPrivacyRule,
  type DataPrivacySnapshot,
  hidesNames,
} from "@langwatch/data-privacy-contract";

import type { PrivacyLicence } from "./data-privacy-host.ts";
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
export const NAMES_BACK_NEEDS_LICENSE = `${NAMES_STOP_HIDDEN} To hide them again, your organization needs an Enterprise license first.`;

/** What hiding names again would need; null where the way back is open. */
export function namesBackNote({
  offer,
  licence,
  acceptance,
  credits,
  isOnFreePlan,
}: {
  offer: PiiRedactionModelOffer;
  /**
   * Null where no license is asked, as on Cloud. While it is not read the note shows too: that
   * the way back needs one is true with or without it.
   */
  licence: PrivacyLicence | null;
  acceptance: ModelAcceptance;
  credits: PrivacyStrictCredits;
  isOnFreePlan: boolean;
}): string | null {
  if (licence !== null) return licence === "enterprise" ? null : NAMES_BACK_NEEDS_LICENSE;
  if (awaitsAcceptance(acceptance)) return NAMES_BACK_NEEDS_PRICE;
  // On Cloud without the model, names are part of a paid plan and credits do not buy them.
  if (offer?.kind === "rule-based" && offer.note === "cloud") {
    return isOnFreePlan ? NAMES_BACK_NEEDS_PLAN : null;
  }
  return acceptance === "accepted" && credits.kind === "empty" ? NAMES_BACK_NEEDS_CREDITS : null;
}

type Baselines = Pick<
  DataPrivacySnapshot,
  "effectiveTeam" | "effectiveTeams" | "effectiveProjects" | "effectiveOrganization" | "available"
>;

/**
 * Whether names are hidden at a scope now, by its rule or an inherited one, and would not be once
 * the rule's PII settings are `after`; undefined is a deleted rule, or one that inherits. Under an
 * organization that hides names the way back is open.
 */
export function stopsHidingNames({
  scope,
  after,
  snapshot,
}: {
  scope: RuleScope;
  after: DataPrivacyConfig["pii"];
  snapshot: Baselines & Pick<DataPrivacySnapshot, "rules">;
}): boolean {
  const { rules } = snapshot;
  // A rule for personal projects only stands on the ordinary rule of its own scope.
  const ordinary = scope.personalOnly
    ? ruleAtScope({ scope: { ...scope, personalOnly: false }, rules })
    : undefined;
  const inherited = ordinary?.config.pii ?? inheritedPii({ rule: scope, snapshot });
  const before = ruleAtScope({ scope, rules })?.config.pii ?? inherited;
  if (!hidesNames(before) || hidesNames(after ?? inherited)) return false;
  const isOrganizationRule = scope.scopeType === "ORGANIZATION" && !scope.personalOnly;
  return isOrganizationRule || !hidesNames(snapshot.effectiveOrganization?.pii);
}

/**
 * Whether no rule of the organization hides names once those at `scopes` stop, which is when
 * self-hosted the way back needs the license. The count covers rules the reader cannot see.
 */
export function isEndOfHidingNames({
  scopes,
  snapshot: { rules, rulesHidingNames },
}: {
  scopes: readonly RuleScope[];
  snapshot: Pick<DataPrivacySnapshot, "rules" | "rulesHidingNames">;
}): boolean {
  const stopping = scopes.filter((scope) => {
    const rule = ruleAtScope({ scope, rules });
    return hidesNames(rule?.config.pii) && !rule?.hidesNamesNowhere;
  });
  return stopping.length > 0 && rulesHidingNames === stopping.length;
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
 * organization's own, or what a project whose rule has no PII settings inherits.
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
  const organization = snapshot.effectiveOrganization?.pii;
  if (stored?.config.pii || scope.scopeType !== "PROJECT") return organization;
  const inherited = inheritedPii({ rule: scope, snapshot });
  const both = [inherited, organization];
  return both.find((pii) => pii?.level === "strict") ?? both.find(hidesNames) ?? inherited;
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
