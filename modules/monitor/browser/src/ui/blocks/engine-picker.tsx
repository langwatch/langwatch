/**
 * The engine row of How to judge: six compact tiles, each with its engine's colour. Engines the
 * editor does not write yet are dimmed and named "Soon" to assistive technology.
 */
import { Box, Button, SimpleGrid } from "@langwatch/design-system/primitives";
import { Bot, Brain, Code, Shield, Sigma, Zap, type LucideIcon } from "lucide-react";

import { ENGINE_CHOICES, type JudgeEngineKind } from "../../model/online-evaluation-judge.ts";

type EngineKind = (typeof ENGINE_CHOICES)[number]["kind"];

/** Each engine's icon and the palette its icon chip is drawn in. */
const LOOKS: Readonly<Record<EngineKind, { icon: LucideIcon; palette: string }>> = {
  llm_judge: { icon: Brain, palette: "blue" },
  decision: { icon: Zap, palette: "teal" },
  agent: { icon: Bot, palette: "purple" },
  code: { icon: Code, palette: "gray" },
  query: { icon: Sigma, palette: "orange" },
  specialised: { icon: Shield, palette: "yellow" },
};

/** The rounded square an engine's icon sits in, in that engine's colour. */
export function EngineIcon({ kind, size = 24 }: { kind: EngineKind; size?: number }) {
  const { icon: Icon, palette } = LOOKS[kind];
  return (
    <Box
      as="span"
      display="grid"
      placeItems="center"
      width={`${size}px`}
      height={`${size}px`}
      borderRadius="md"
      flexShrink={0}
      bg={`${palette}.subtle`}
      color={`${palette}.fg`}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.58)} />
    </Box>
  );
}

export function EnginePicker({
  value,
  onChange,
  disabled,
}: {
  value: JudgeEngineKind | null;
  onChange: (engine: JudgeEngineKind) => void;
  disabled?: boolean;
}) {
  return (
    <SimpleGrid
      columns={{ base: 3, md: 6 }}
      gap={1.5}
      as="fieldset"
      border="none"
      padding={0}
      margin={0}
      minWidth={0}
      aria-label="How to judge"
      data-testid="engine-picker"
    >
      {ENGINE_CHOICES.map((choice) => {
        const isPicked = value === choice.kind;
        return (
          <Button
            key={choice.kind}
            variant="outline"
            height="auto"
            minHeight="68px"
            paddingX={1}
            paddingTop={2}
            paddingBottom={1.5}
            flexDirection="column"
            justifyContent="flex-start"
            gap={1}
            whiteSpace="normal"
            borderRadius="lg"
            bg="bg.panel"
            borderColor={isPicked ? "orange.solid" : "border"}
            borderStyle={value === null ? "dashed" : "solid"}
            outline={isPicked ? "1px solid" : "none"}
            outlineColor="orange.solid"
            color={isPicked ? "fg" : "fg.muted"}
            fontWeight={isPicked ? "medium" : "normal"}
            textStyle="xs"
            lineHeight="1.2"
            textAlign="center"
            _hover={{ bg: "bg.subtle", color: "fg" }}
            _disabled={{
              opacity: 1,
              color: "fg.subtle",
              cursor: "not-allowed",
              _hover: { bg: "bg.panel" },
            }}
            aria-pressed={isPicked}
            title={choice.soon ? `${choice.label} is coming soon` : undefined}
            disabled={disabled || choice.soon}
            onClick={() => {
              if (!choice.soon) onChange(choice.kind as JudgeEngineKind);
            }}
            data-testid={`engine-${choice.kind}`}
          >
            <EngineIcon kind={choice.kind} />
            {choice.label}
            {choice.soon && (
              <Box as="span" textStyle="2xs" color="fg.subtle" lineHeight="1">
                Soon
              </Box>
            )}
          </Button>
        );
      })}
    </SimpleGrid>
  );
}
