/** One answer a judge can give, as a small pill: red when it fails, green when it passes. */
import { Button, HStack, IconButton } from "@langwatch/design-system/primitives";
import { X } from "lucide-react";

const TONES = {
  fail: { bg: "red.subtle", color: "red.fg" },
  pass: { bg: "green.subtle", color: "green.fg" },
  neutral: { bg: "bg.muted", color: "fg.muted" },
} as const;

export function AnswerChip({
  label,
  tone,
  testId,
  onToggle,
  onRemove,
}: {
  label: string;
  tone: keyof typeof TONES;
  testId: string;
  /** Switches whether the answer counts as a fail; absent, the chip only shows it. */
  onToggle?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
}) {
  const isFail = tone === "fail";
  return (
    <HStack
      gap={0}
      height="22px"
      paddingLeft={2.5}
      paddingRight={onRemove ? 1 : 2.5}
      borderRadius="full"
      textStyle="xs"
      fontWeight="medium"
      lineHeight="1"
      {...TONES[tone]}
      data-fail={isFail}
      data-testid={testId}
    >
      {onToggle ? (
        <Button
          variant="plain"
          height="22px"
          minWidth={0}
          padding={0}
          textStyle="xs"
          lineHeight="1"
          color="inherit"
          fontWeight="medium"
          aria-pressed={isFail}
          aria-label={`${label}: ${isFail ? "counts as a fail" : "does not count as a fail"}`}
          title={isFail ? "Counts as a fail" : "Does not count as a fail"}
          onClick={onToggle}
        >
          {label}
        </Button>
      ) : (
        label
      )}
      {onRemove && (
        <IconButton
          variant="plain"
          color="inherit"
          opacity={0.6}
          _hover={{ opacity: 1 }}
          width="18px"
          minWidth="18px"
          height="18px"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
        >
          <X size={11} />
        </IconButton>
      )}
    </HStack>
  );
}
