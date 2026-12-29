/**
 * The star on a library row that puts the board in the member's Dashboards sidebar or takes it
 * out. Its name says which it does, so it carries no pressed state. Presentational.
 */

import { Box, IconButton } from "@langwatch/design-system/primitives";
import { Star } from "lucide-react";

/**
 * A starred board's icon in the Dashboards sidebar: the library's filled star, in its colour.
 * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
 */
export function StarredRowIcon({ size }: { size: number }) {
  return (
    <Box as="span" display="inline-flex" color="yellow.solid" data-testid="starred-row-icon">
      <Star size={size} fill="currentColor" strokeWidth={1.9} aria-hidden />
    </Box>
  );
}

/** @deprecated No screen stars a board any more: it lists where it was made (ADR-004). */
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
