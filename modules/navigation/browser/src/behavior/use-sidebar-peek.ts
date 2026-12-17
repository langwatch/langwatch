import { type FocusEvent, type KeyboardEvent, useRef, useState } from "react";

/** The Support menu is drawn outside the column: its own Escape closes it alone. */
const isOwnEscape = ({ key, currentTarget, target }: KeyboardEvent<HTMLElement>): boolean =>
  key === "Escape" && target instanceof Node && currentTarget.contains(target);

/** When the whole menu is out over the page from its icon column: pointed at, or tabbed into. */
export function useSidebarPeek({
  isCompact,
  isCollapsible,
}: {
  isCompact: boolean;
  /** Only a sidebar the reader collapses answers the keyboard; a small screen's does not. */
  isCollapsible: boolean;
}) {
  const [isHovered, setIsHovered] = useState(false);
  const [hasKeyboardFocus, setHasKeyboardFocus] = useState(false);
  const columnRef = useRef<HTMLDivElement>(null);
  // Put away by a key: the focus still inside brings the menu out again only once it moves on.
  const isPutAway = useRef(false);

  /** Back to the icons at once, though the pointer or the focus is still inside. */
  const slideIn = () => {
    setIsHovered(false);
    setHasKeyboardFocus(false);
  };
  const putAway = () => {
    slideIn();
    isPutAway.current = columnRef.current?.contains(document.activeElement) ?? false;
  };

  return {
    isOverPage: isCompact && (isHovered || (isCollapsible && hasKeyboardFocus)),
    slideIn,
    putAway,
    columnProps: {
      ref: columnRef,
      onMouseEnter: () => isCompact && setIsHovered(true),
      onMouseLeave: () => isCompact && setIsHovered(false),
      onFocus: ({ target }: FocusEvent<HTMLElement>) => {
        if (!isPutAway.current && target.matches(":focus-visible")) setHasKeyboardFocus(true);
      },
      onBlur: ({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
        if (currentTarget.contains(relatedTarget)) return;
        setHasKeyboardFocus(false);
        isPutAway.current = false;
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.key === "Tab") isPutAway.current = false;
        if (isCollapsible && isOwnEscape(event)) putAway();
      },
    },
  };
}
