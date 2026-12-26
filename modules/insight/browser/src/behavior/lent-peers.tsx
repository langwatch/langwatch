/** What trace lends this module (§10.1). */

import { Lent } from "@langwatch/browser-host/lent";
import { AgentActionsMenuToken, type AgentActionsMenuProps } from "@langwatch/trace-client";

/** Trace's agent actions menu, drawn as trace lends it; nothing where trace lends none. */
export function AgentActionsMenu(props: AgentActionsMenuProps) {
  return <Lent of={AgentActionsMenuToken} props={props} />;
}
