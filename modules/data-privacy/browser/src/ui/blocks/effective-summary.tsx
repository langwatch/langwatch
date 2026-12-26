import {
  CONTENT_CATEGORIES,
  type DataPrivacySnapshot,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { SettingsSection } from "@langwatch/design-system/settings-section";

import {
  CATEGORY_LABELS,
  DISPOSITION_LABELS,
  PII_LABELS,
} from "../../model/data-privacy-labels.ts";
import {
  PII_REDACTION_MODEL_NAME,
  type PiiRedactionModelOffer,
  stoppedUntilOf,
} from "../../model/pii-redaction-level-offer.ts";

/**
 * What is ACTUALLY applied once the rules above cascade down. Declared
 * structurally, not imported from `@langwatch/authz-browser` — this block reads
 * only three fields, narrower than that import's shape.
 */
export type EffectiveScopeSelection =
  | { kind: "all" }
  | { kind: "team-current" }
  | { kind: "project-current" }
  | { kind: "specific"; scopeType: string; scopeId: string; name?: string };

/**
 * The effective view follows the scope filter: org baseline for "All you can see" or the
 * organization, a team's baseline for a team, full cascade for the page's project. A scope
 * the snapshot holds no policy for shows the page's own anchor, labelled as that anchor.
 */
export function pickEffectiveForScope(
  snapshot: DataPrivacySnapshot,
  scopeFilter: EffectiveScopeSelection,
  currentTeamId: string | null,
): { effective: ResolvedDataPrivacy; scopeLabel: string } {
  const organization = snapshot.effectiveOrganization
    ? { effective: snapshot.effectiveOrganization, scopeLabel: "this organization" }
    : null;
  const picksOrganization =
    scopeFilter.kind === "all" ||
    (scopeFilter.kind === "specific" && scopeFilter.scopeType === "ORGANIZATION");
  if (picksOrganization && organization) return organization;

  const team = selectedTeam({ scopeFilter, currentTeamId });
  if (team) {
    const isCurrent = team.id === currentTeamId;
    // The single team baseline is the page project's team; the organization read has none.
    const current = isCurrent && snapshot.projectId !== null ? snapshot.effectiveTeam : null;
    const effective = snapshot.effectiveTeams[team.id] ?? current;
    if (effective) {
      return { effective, scopeLabel: isCurrent ? "this team" : (team.name ?? "this team") };
    }
  }

  if (snapshot.projectId === null && organization) return organization;
  return { effective: snapshot.effective, scopeLabel: "this project" };
}

function selectedTeam({
  scopeFilter,
  currentTeamId,
}: {
  scopeFilter: EffectiveScopeSelection;
  currentTeamId: string | null;
}): { id: string; name?: string } | null {
  if (scopeFilter.kind === "team-current") return currentTeamId ? { id: currentTeamId } : null;
  if (scopeFilter.kind === "specific" && scopeFilter.scopeType === "TEAM") {
    return { id: scopeFilter.scopeId, name: scopeFilter.name };
  }
  return null;
}

/** With the model offered, Essential and Strict also say what runs them. */
function piiLevelLabel({
  pii,
  offer,
  strictAwaitsAcceptance,
}: {
  pii: ResolvedDataPrivacy["pii"];
  offer: PiiRedactionModelOffer;
  strictAwaitsAcceptance: boolean;
}): string {
  if (pii.level === "custom") {
    return `Custom (${pii.entities.length} ${pii.entities.length === 1 ? "type" : "types"})`;
  }
  if (offer?.kind === "model" && pii.level === "strict") {
    const until = stoppedUntilOf(offer);
    if (until) return `Strict · stopped until ${until}`;
    return strictAwaitsAcceptance
      ? "Strict · rule-based (Presidio)"
      : `Strict · ${PII_REDACTION_MODEL_NAME}`;
  }
  if (offer?.kind === "model" && pii.level === "essential") {
    return "Essential · standard detection";
  }
  return PII_LABELS[pii.level];
}

export function EffectiveSummary({
  snapshot,
  scopeFilter,
  currentTeamId,
  piiRedactionModelOffer = null,
  strictAwaitsAcceptance = false,
}: {
  snapshot: DataPrivacySnapshot;
  scopeFilter: EffectiveScopeSelection;
  currentTeamId: string | null;
  /** The Strict offer; null names levels as before. */
  piiRedactionModelOffer?: PiiRedactionModelOffer;
  /** Until an organization admin accepts the price, Strict runs rule-based. */
  strictAwaitsAcceptance?: boolean;
}) {
  const { effective, scopeLabel } = pickEffectiveForScope(snapshot, scopeFilter, currentTeamId);
  const piiValue = piiLevelLabel({
    pii: effective.pii,
    offer: piiRedactionModelOffer,
    strictAwaitsAcceptance,
  });
  const secretsValue = `${effective.secrets.enabled ? "On" : "Off"}${
    effective.secrets.customPatterns.length > 0
      ? ` · ${effective.secrets.customPatterns.length} custom ${
          effective.secrets.customPatterns.length === 1 ? "pattern" : "patterns"
        }`
      : ""
  }`;
  const effectiveRows: { term: string; value: string }[] = [
    ...CONTENT_CATEGORIES.map((category) => ({
      term: CATEGORY_LABELS[category],
      value: DISPOSITION_LABELS[effective.categories[category].disposition],
    })),
    ...(effective.customAttributes.length > 0
      ? [
          {
            term: "Attribute rules",
            value: effective.customAttributes
              .map(
                (rule) =>
                  `${rule.pattern} ${rule.disposition === "drop" ? "dropped" : "restricted"}`,
              )
              .join(" · "),
          },
        ]
      : []),
    { term: "PII redaction", value: piiValue },
    { term: "Secrets redaction", value: secretsValue },
  ];
  return (
    <SettingsSection
      divided={false}
      title={`Effective for ${scopeLabel}`}
      hint="What is actually applied, after the rules above cascade down."
    >
      <Card padding="none">
        <ListTable variant="embedded" density="compact" aria-label="Effective privacy settings">
          <ListTable.Body>
            {effectiveRows.map(({ term, value }) => (
              <ListTable.Row key={term}>
                <ListTable.Cell tone="muted">{term}</ListTable.Cell>
                <ListTable.Cell align="end">{value}</ListTable.Cell>
              </ListTable.Row>
            ))}
          </ListTable.Body>
        </ListTable>
      </Card>
    </SettingsSection>
  );
}
