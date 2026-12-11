import { AccessState } from "@langwatch/design-system/access-state";
import { Box, Button } from "@langwatch/design-system/primitives";
import { LANGY_CONVERSATION_VISIBILITY } from "@langwatch/langy-contract";

import { LANGY_VISIBILITY_LOOK } from "../../elements/langy-visibility-look.ts";
import { panelGutter } from "./langy-panel-chrome.ts";

const TeamIcon = LANGY_VISIBILITY_LOOK[LANGY_CONVERSATION_VISIBILITY.TEAM].icon;

/**
 * Stands in for the composer under a team chat a teammate started: only its starter posts
 * until several members can (ADR-232 d9, Interim). Spec: specs/langy/team-conversation.feature
 * (A team member reads a team conversation someone else started but cannot post in it yet)
 */
export function LangyReadOnlyTeamChat({
  floating,
  onStartTeam,
}: {
  floating: boolean;
  onStartTeam: () => void;
}) {
  return (
    <Box paddingX={panelGutter(floating)} paddingY="3">
      <AccessState
        kind="permission"
        compact
        centered
        title="Read-only for now"
        description="Only the person who started this chat can post in it for now."
        actions={
          <Button variant="outline" size="sm" onClick={onStartTeam}>
            <TeamIcon size={14} aria-hidden />
            New team conversation
          </Button>
        }
      />
    </Box>
  );
}
