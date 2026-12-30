import { useEffect, useEffectEvent } from "react";

import { sidebarShortcut } from "../model/sidebar-shortcut.ts";

/** The chord's own keys and no other modifier. */
function isSidebarShortcut(event: KeyboardEvent): boolean {
  const [{ keys }] = sidebarShortcut().alternatives;
  const held = {
    Meta: event.metaKey,
    Control: event.ctrlKey,
    Alt: event.altKey,
    Shift: event.shiftKey,
  };
  return (
    keys.includes(event.key.toLowerCase()) &&
    Object.entries(held).every(([modifier, isHeld]) => isHeld === keys.includes(modifier))
  );
}

const TEXT_FIELD =
  'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable="true"], [role="textbox"]';

/** In a text field the keys mean bold to the reader's fingers, so the sidebar leaves them alone. */
function isTyping({ target }: KeyboardEvent): boolean {
  return target instanceof Element && target.closest(TEXT_FIELD) !== null;
}

/** The shortcut collapses and opens the sidebar, unless something else has used the keys. */
export function useSidebarShortcut({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}): void {
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!isSidebarShortcut(event) || event.defaultPrevented || isTyping(event)) return;
    event.preventDefault();
    if (!event.repeat) onToggle();
  });
  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [enabled]);
}
