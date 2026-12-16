/**
 * `/waiting-for-access`: where `/` lands a member who reaches no team yet, instead of a product
 * they have no seat for. Spec: modules/organization/specs/team-access-waiting.feature
 */
import { useOrganizationHost } from "../../../model/organization-host.ts";
import { TeamAccessWaiting } from "../team-access-waiting.tsx";

export default function WaitingForTeamAccessScreen() {
  const host = useOrganizationHost();
  return (
    <TeamAccessWaiting
      organizationName={host.organization()?.name ?? "your organization"}
      // Home asks the server again: once a team is added, it answers with its project.
      onCheckAccess={() => window.location.assign("/")}
      showsHomeLink={false}
    />
  );
}
