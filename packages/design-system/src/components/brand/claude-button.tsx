/**
 * Anthropic's "Sign in with Claude" button, as their button rules draw it: only the size and the
 * light or dark variant may change, so every length is in em and the colours are theirs.
 * platform.claude.com/docs/en/manage-claude/oauth-apps/buttons (ADR-268 decision 7).
 */
import { chakra, Spinner } from "@chakra-ui/react";
import type { ReactNode } from "react";

import { ClaudeMark } from "./claude-mark.tsx";

/** Light on a light page, dark on a dark one: the two variants Anthropic allows. */
const COLOURS = {
  fill: { base: "#FFFFFF", _dark: "#141413" },
  fillHover: { base: "#F5F4ED", _dark: "#262624" },
  text: { base: "#141413", _dark: "#FAF9F5" },
  border: { base: "#87867F", _dark: "#73726C" },
} as const;

/** One of the phrases Anthropic lists for this button. */
export type ClaudeButtonLabel =
  | "Sign in with Claude"
  | "Sign up with Claude"
  | "Continue with Claude"
  | "Log in with Claude"
  | "Link your Claude account"
  | "Link your Claude identity";

export function ClaudeButton({
  label,
  onClick,
  isBusy = false,
  fontSize = "14px",
  width,
  badge,
  testId,
}: {
  label: ClaudeButtonLabel;
  onClick: () => void;
  isBusy?: boolean;
  /** The one size knob: every other length scales with it. 14px draws the 40px button. */
  fontSize?: string;
  width?: string;
  /** Drawn outside the button's face, e.g. "Last used". */
  badge?: ReactNode;
  testId?: string;
}) {
  return (
    <chakra.button
      type="button"
      onClick={onClick}
      disabled={isBusy}
      aria-busy={isBusy || undefined}
      data-testid={testId}
      position="relative"
      display="inline-flex"
      alignItems="center"
      justifyContent="center"
      gap={`calc(10em / 14)`}
      boxSizing="border-box"
      width={width}
      minHeight={`calc(40em / 14)`}
      paddingY={`calc(8em / 14)`}
      paddingX={`calc(12em / 14)`}
      borderWidth="1px"
      borderStyle="solid"
      borderColor={COLOURS.border}
      borderRadius={`calc(8em / 14)`}
      background={COLOURS.fill}
      color={COLOURS.text}
      fontFamily='ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
      fontWeight={500}
      fontSize={fontSize}
      lineHeight={1.4286}
      letterSpacing="normal"
      textTransform="none"
      cursor="pointer"
      _hover={{ background: COLOURS.fillHover }}
      _disabled={{ cursor: "progress" }}
      _focusVisible={{
        outline: "2px solid",
        outlineColor: COLOURS.text,
        outlineOffset: "2px",
        boxShadow: "0 0 0 2px",
        boxShadowColor: COLOURS.fill,
      }}
    >
      {isBusy ? <Spinner size="sm" /> : <ClaudeMark size={`calc(20em / 14)`} />}
      {label}
      {badge}
    </chakra.button>
  );
}
