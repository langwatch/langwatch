/**
 * The engine row of How to judge: six engines, four of which the editor writes today. The rest
 * are shown with "Soon" so the row reads the same as the full set; Deterministic is "Soon" where
 * the micro-batch does not run.
 */
import { Box, Button, SimpleGrid, Text } from "@langwatch/design-system/primitives";
import { Bot, Brain, Code, Shield, Sigma, Zap, type LucideIcon } from "lucide-react";

import { ENGINE_CHOICES, type JudgeEngineKind } from "../../model/online-evaluation-judge.ts";

const ICONS: Readonly<Record<(typeof ENGINE_CHOICES)[number]["kind"], LucideIcon>> = {
  llm_judge: Brain,
  decision: Zap,
  agent: Bot,
  code: Code,
  query: Sigma,
  specialised: Shield,
};

export function EnginePicker({
  value,
  onChange,
  disabled,
  isMicrobatchEnabled = false,
}: {
  value: JudgeEngineKind | null;
  onChange: (engine: JudgeEngineKind) => void;
  disabled?: boolean;
  /** Whether the project runs the micro-batch, which the deterministic engine runs on. */
  isMicrobatchEnabled?: boolean;
}) {
  return (
    <SimpleGrid
      columns={{ base: 3, md: 6 }}
      gap={2}
      as="fieldset"
      border="none"
      padding={0}
      margin={0}
      minWidth={0}
      aria-label="How to judge"
      data-testid="engine-picker"
    >
      {ENGINE_CHOICES.map((choice) => {
        const Icon = ICONS[choice.kind];
        const isPicked = value === choice.kind;
        const isSoon = choice.soon || (choice.needsMicrobatch && !isMicrobatchEnabled);
        return (
          <Button
            key={choice.kind}
            variant="outline"
            height="auto"
            paddingY={3}
            flexDirection="column"
            gap={1.5}
            whiteSpace="normal"
            aria-pressed={isPicked}
            borderColor={isPicked ? "accent.solid" : "border"}
            borderWidth={isPicked ? "2px" : "1px"}
            disabled={disabled || isSoon}
            onClick={() => {
              if (!isSoon) onChange(choice.kind as JudgeEngineKind);
            }}
            data-testid={`engine-${choice.kind}`}
          >
            <Icon size={16} aria-hidden />
            <Text as="span" textStyle="xs" fontWeight="medium" textAlign="center">
              {choice.label}
            </Text>
            {isSoon && (
              <Box as="span" textStyle="2xs" color="fg.muted">
                Soon
              </Box>
            )}
          </Button>
        );
      })}
    </SimpleGrid>
  );
}
