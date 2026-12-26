import { Text } from "@langwatch/design-system/primitives";
import type { GovernanceActorWorkspace } from "@langwatch/enterprise-governance-contract";

import { api } from "../../../behavior/governance-api.ts";
import { Link } from "../../../ui/elements/governance-link.tsx";

/**
 * The way from a person's page into their personal workspace, or why there is none. A read that
 * fails leaves the link: the project itself refuses whoever may not look (ADR-272).
 */
export function PersonalWorkspaceLink({
  organizationId,
  workspace,
  withNote = false,
}: {
  organizationId: string;
  workspace: GovernanceActorWorkspace;
  /** Says under the link where it leads and that each look is recorded. */
  withNote?: boolean;
}) {
  const privacyQuery = api.project.personalPrivacy.useQuery(
    { organizationId, projectId: workspace.projectId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const privacy = privacyQuery.data;

  if (!privacy && !privacyQuery.isError) return null;
  if (privacy?.isClosed) {
    return (
      <Text fontSize="sm" color="fg.muted">
        Their personal project is private. Spend is still counted here.
      </Text>
    );
  }
  return (
    <>
      <Link
        href={`/${workspace.projectSlug}/traces`}
        color="accent.fg"
        fontSize="sm"
        fontWeight="medium"
      >
        View {workspace.displayName}'s personal workspace →
      </Link>
      {withNote && (
        <Text fontSize="xs" color="fg.subtle" marginTop={1}>
          Opens their trace explorer with a 'Viewing as admin' banner. Each access is recorded at
          /settings/audit-log.
        </Text>
      )}
    </>
  );
}
