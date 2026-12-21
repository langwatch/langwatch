import type { ShortcutChord, ShortcutDefinition } from "@langwatch/design-system/shortcut-hint";

import { getIsMac } from "../features/command-bar/model/command-platform.ts";

/**
 * `⌘B` on a Mac and `Ctrl+B` elsewhere, the one chord matched, shown and announced: a Mac's
 * `Ctrl+B` moves the caret in a text field.
 */
export function sidebarShortcut(): ShortcutDefinition & { alternatives: readonly [ShortcutChord] } {
  return { alternatives: [{ keys: [getIsMac() ? "Meta" : "Control", "b"] }] };
}
