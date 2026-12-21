import type { LangyAskGate } from "@langwatch/langy-client";

import { useShowLangy } from "../features/langy/behavior/use-show-langy.ts";
import { useLangyHost } from "../model/langy-host.ts";

/** The grant that lets a reader start a conversation, beside the one that shows Langy. */
const LANGY_CREATE_PERMISSION = "langy:create";

/**
 * Whether another module's screen may offer "ask Langy about this": Langy is shown to the
 * reader (grant, release flag, not the demo project) and they may start a conversation.
 * Spec: modules/langy/specs/langy-ask-launch.feature
 */
export const langyAskGate: LangyAskGate = {
  useCanAsk: () => {
    const showLangy = useShowLangy();
    const host = useLangyHost();
    return showLangy && host.hasPermission(LANGY_CREATE_PERMISSION);
  },
};
