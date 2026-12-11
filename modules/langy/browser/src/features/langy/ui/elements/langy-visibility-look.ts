import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";
import { Lock, type LucideIcon, Users } from "lucide-react";

/** How a conversation kind is drawn: icon plus word, so it never rests on colour. */
export interface LangyVisibilityLook {
  icon: LucideIcon;
  label: string;
}

/** The one Team and Private icon and word, shared by New chat, Recent chats and the Team chip. */
export const LANGY_VISIBILITY_LOOK: Readonly<
  Record<LangyConversationVisibility, LangyVisibilityLook>
> = {
  [LANGY_CONVERSATION_VISIBILITY.TEAM]: { icon: Users, label: "Team" },
  [LANGY_CONVERSATION_VISIBILITY.PRIVATE]: { icon: Lock, label: "Private" },
};
