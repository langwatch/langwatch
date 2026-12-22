import { AccessState } from "@langwatch/design-system/access-state";
import { Box, Button } from "@langwatch/design-system/primitives";
import { LANGY_CONVERSATION_VISIBILITY } from "@langwatch/langy-contract";

import { LANGY_VISIBILITY_LOOK } from "../../elements/langy-visibility-look.ts";
import { panelGutter } from "./langy-panel-chrome.ts";

const PrivateIcon = LANGY_VISIBILITY_LOOK[LANGY_CONVERSATION_VISIBILITY.PRIVATE].icon;

/**
 * Body of a team chat the reader lost access to (ADR-232, decision 7): no messages, no composer.
 * Spec: specs/langy/team-conversation.feature
 * (A team conversation shows as closed to someone who lost access)
 */
export function LangyClosedTeamChat({
  floating,
  onStartPrivate,
}: {
  floating: boolean;
  onStartPrivate: () => void;
}) {
  return (
    <Box
      flex={1}
      minHeight={0}
      display="flex"
      alignItems="center"
      paddingX={panelGutter(floating)}
      paddingY="6"
    >
      <AccessState
        kind="permission"
        compact
        centered
        title="This team conversation is closed"
        description="You're no longer on this project's team, so its messages are hidden."
        actions={
          <Button variant="outline" size="sm" onClick={onStartPrivate}>
            <PrivateIcon size={14} aria-hidden />
            Start a private conversation
          </Button>
        }
      />
    </Box>
  );
}
