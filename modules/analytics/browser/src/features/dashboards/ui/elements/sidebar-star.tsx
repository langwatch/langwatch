/**
 * The star on a library row that puts the board in the member's Dashboards sidebar or takes it
 * out. Its name says which it does, so it carries no pressed state. Presentational.
 */

import { IconButton } from "@langwatch/design-system/primitives";
import { Star } from "lucide-react";

export function SidebarStar({
  name,
  isStarred,
  onToggle,
}: {
  /** The board's name, for the button's own name. */
  name: string;
  isStarred: boolean;
  onToggle: () => void;
}) {
  const label = isStarred ? `Remove ${name} from the sidebar` : `Add ${name} to the sidebar`;
  return (
    <IconButton
      variant="ghost"
      size="xs"
      minWidth={0}
      borderRadius="md"
      color={isStarred ? "yellow.solid" : "fg.subtle"}
      _hover={{ color: isStarred ? "yellow.solid" : "fg", background: "bg.muted" }}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      <Star size={15} fill={isStarred ? "currentColor" : "none"} strokeWidth={1.9} aria-hidden />
    </IconButton>
  );
}
