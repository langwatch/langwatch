import { ClaudeButton } from "@langwatch/design-system/claude-button";
import type { ReactNode } from "react";

import "./auth-front-door.css";

/** The rail's 44px: Anthropic's 40px button scaled by its one size knob (44 / 40 x 14px). */
const RAIL_FONT_SIZE = "15.4px";

/** Claude's own button on the rail, in Anthropic's look rather than ours (ADR-268 decision 7). */
export function ClaudeMethodButton({
  badge,
  isBusy,
  onClick,
}: {
  badge?: ReactNode;
  isBusy?: boolean;
  onClick: () => void;
}) {
  return (
    <ClaudeButton
      label="Continue with Claude"
      width="100%"
      fontSize={RAIL_FONT_SIZE}
      isBusy={isBusy}
      onClick={onClick}
      testId="sign-in-method-claude"
      badge={badge ? <span className="lw-front-door-badge-float">{badge}</span> : null}
    />
  );
}
