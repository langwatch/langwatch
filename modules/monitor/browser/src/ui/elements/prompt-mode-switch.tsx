/**
 * Under the label of an LLM judge's prompt, on hover or focus: writes it as messages, or back as
 * one prompt. Its room is kept, so nothing moves when it shows.
 */
import { Button } from "@langwatch/design-system/primitives";
import type { JudgePromptMode } from "@langwatch/monitor-contract/draft";

const OTHER_MODE = {
  prompt: { mode: "messages", label: "Use messages" },
  messages: { mode: "prompt", label: "Use one prompt" },
} as const satisfies Record<JudgePromptMode, { mode: JudgePromptMode; label: string }>;

export function PromptModeSwitch({
  mode,
  onChange,
}: {
  mode: JudgePromptMode;
  onChange: (mode: JudgePromptMode) => void;
}) {
  const other = OTHER_MODE[mode];
  return (
    <Button
      size="2xs"
      variant="plain"
      height="auto"
      minWidth={0}
      padding={0}
      color="fg.muted"
      fontWeight="normal"
      opacity={0}
      transition="opacity 0.15s"
      _groupHover={{ opacity: 1 }}
      _focusVisible={{ opacity: 1 }}
      _hover={{ color: "fg" }}
      // A touch screen has no hover to show it on.
      css={{ "@media (hover: none)": { opacity: 1 } }}
      onClick={() => onChange(other.mode)}
      data-testid="editing-mode-switch"
    >
      {other.label}
    </Button>
  );
}
