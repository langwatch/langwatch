import { useEffect } from "react";

import { navigationApi } from "../../behavior/navigation-api.ts";
import type { OtherPersonsProject } from "../../behavior/use-other-persons-project.ts";
import { usePersonalProjectPrivacy } from "../../behavior/use-personal-project-privacy.ts";
import { AdminViewingAsBanner } from "../blocks/admin-viewing-as-banner.tsx";

/**
 * An admin inside somebody else's personal workspace: the banner, and one view row per workspace.
 * Neither while the project is closed to them, because nothing is viewed then.
 */
export function AdminViewingAs({ organizationId, projectId, team }: OtherPersonsProject) {
  const privacy = usePersonalProjectPrivacy({ organizationId, projectId });
  const isInside = privacy !== undefined && !privacy?.isClosed;

  // Fail-quiet: a refused emission must not stop the page rendering.
  const { mutate: record, isPending: isRecording } =
    navigationApi.governance.recordWorkspaceView.useMutation();
  useEffect(() => {
    if (!isInside || isRecording) return;
    record({ organizationId, targetTeamId: team.id, kind: "personal", workspaceLabel: team.name });
    // The identity of the workspace is what a new emission turns on; the
    // mutation object is new on every render and would fire a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isInside, team.id, organizationId, team.name]);

  if (!isInside) return null;
  // With no owner on record, or let in while overseer access is off, a reader may change things.
  const isOverseer = !!team.ownerUserId && privacy?.areAdminsClosedOut === false;
  return <AdminViewingAsBanner workspaceLabel={team.name} isOverseer={isOverseer} />;
}
