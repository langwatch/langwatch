/**
 * One underlined part of the Plain words sentence; a native button, so the popover it opens is
 * reachable from the keyboard.
 */
import { chakra } from "@langwatch/design-system/primitives";

export const SentenceToken = chakra("button", {
  base: {
    display: "inline",
    color: "fg",
    fontWeight: "medium",
    textDecoration: "underline",
    textDecorationColor: "border.emphasized",
    textDecorationThickness: "1.5px",
    textUnderlineOffset: "4px",
    borderRadius: "xs",
    paddingX: "1px",
    cursor: "pointer",
    transition: "background 0.15s ease, text-decoration-color 0.15s ease",
    // What Langy just added, until the member keeps it.
    "&[data-lit]": { color: "purple.fg", bg: "purple.subtle", textDecorationColor: "purple.fg" },
    _hover: { bg: "orange.solid/12", textDecorationColor: "orange.solid" },
    _expanded: { bg: "orange.solid/12", textDecorationColor: "orange.solid" },
    _invalid: { textDecorationColor: "fg.error" },
    _disabled: { cursor: "default", textDecorationColor: "border", _hover: { bg: "transparent" } },
  },
});

/** The small "Add condition" and "Add variable" buttons after the sentence, as in Variables. */
export const SentenceAddLink = chakra("button", {
  base: {
    display: "inline-flex",
    alignItems: "center",
    gap: 1,
    height: 6,
    marginLeft: 2,
    paddingX: 2,
    textStyle: "xs",
    verticalAlign: "middle",
    color: "fg.muted",
    bg: "bg.panel",
    borderWidth: "1px",
    borderColor: "border",
    borderRadius: "md",
    whiteSpace: "nowrap",
    cursor: "pointer",
    _hover: { color: "fg", bg: "bg.subtle" },
    _expanded: { color: "fg", borderColor: "border.emphasized" },
    _disabled: { display: "none" },
  },
});
