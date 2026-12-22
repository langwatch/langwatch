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
    _hover: { bg: "orange.solid/12", textDecorationColor: "orange.solid" },
    _expanded: { bg: "orange.solid/12", textDecorationColor: "orange.solid" },
    _invalid: { textDecorationColor: "fg.error" },
    _disabled: { cursor: "default", textDecorationColor: "border", _hover: { bg: "transparent" } },
  },
});

/** The quiet "+ condition" and "+ variable" links that end the sentence. */
export const SentenceAddLink = chakra("button", {
  base: {
    display: "inline",
    marginLeft: 2,
    textStyle: "xs",
    lineHeight: "inherit",
    verticalAlign: "baseline",
    color: "fg.subtle",
    whiteSpace: "nowrap",
    cursor: "pointer",
    _hover: { color: "fg.muted" },
    _expanded: { color: "orange.fg" },
    _disabled: { display: "none" },
  },
});
