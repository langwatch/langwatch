/**
 * What the Data Privacy page reads its settings against: the project in scope, else the
 * organization itself, so an organization with no project yet can still set its rules.
 */
import type { PrivacyHostScope } from "./data-privacy-host.ts";

export type PrivacyAnchor =
  | { kind: "project"; projectId: string }
  | { kind: "organization"; organizationId: string };

/** The project when one is in scope, the organization otherwise, or null with neither. */
export function privacyAnchorOf(scope: PrivacyHostScope): PrivacyAnchor | null {
  if (scope.projectId) return { kind: "project", projectId: scope.projectId };
  if (scope.organizationId) return { kind: "organization", organizationId: scope.organizationId };
  return null;
}

/** The project the page was opened from, or null when it was opened at the organization. */
export function anchorProjectId(anchor: PrivacyAnchor): string | null {
  return anchor.kind === "project" ? anchor.projectId : null;
}
