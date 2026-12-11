import { AccessState } from "@langwatch/design-system/access-state";
import { Box, Button } from "@langwatch/design-system/primitives";
import { Lock } from "lucide-react";

import { panelGutter } from "./langy-panel-chrome.ts";

/**
 * The body of a team conversation the reader is no longer on the team for (ADR-232, decision 7):
 * none of its messages and no composer, only the way on to a private conversation.
 * Spec: specs/langy/team-conversation.feature (A team conversation shows as closed to someone who lost access)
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
            <Lock size={14} aria-hidden />
            Start a private conversation
          </Button>
        }
      />
    </Box>
  );
}
