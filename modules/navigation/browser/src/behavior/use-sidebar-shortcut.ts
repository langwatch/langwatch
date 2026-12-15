import type { ShortcutDefinition } from "@langwatch/design-system/shortcut-hint";
import { useEffect, useEffectEvent } from "react";

import { getIsMac } from "../features/command-bar/model/command-platform.ts";

export const SIDEBAR_SHORTCUT: ShortcutDefinition = {
  alternatives: [{ keys: ["Meta", "b"] }, { keys: ["Control", "b"] }],
};

/** `⌘B` on a Mac and `Ctrl+B` elsewhere: a Mac's `Ctrl+B` moves the caret in a text field. */
function isSidebarShortcut(event: KeyboardEvent): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "b") return false;
  const [held, other] = getIsMac()
    ? [event.metaKey, event.ctrlKey]
    : [event.ctrlKey, event.metaKey];
  return held && !other;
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
