/**
 * The engine row of How to judge: six compact tiles, each with its engine's colour. Engines the
 * editor does not write yet, and Deterministic where the micro-batch does not run, are shown
 * dimmed, with one line under the tiles saying why.
 */
import { Box, Button, SimpleGrid, Text, VStack } from "@langwatch/design-system/primitives";
import { Bot, Brain, Code, Shield, Sigma, Zap, type LucideIcon } from "lucide-react";

import {
  ENGINE_CHOICES,
  unavailableEnginesNoteOf,
  type JudgeEngineKind,
} from "../../model/online-evaluation-judge.ts";

type EngineKind = (typeof ENGINE_CHOICES)[number]["kind"];

/** Each engine's icon, its chip fill and its icon colour. */
const LOOKS: Readonly<Record<EngineKind, { icon: LucideIcon; fill: string; ink: string }>> = {
  llm_judge: { icon: Brain, fill: "blue.muted", ink: "blue.fg" },
  decision: { icon: Zap, fill: "teal.muted", ink: "teal.fg" },
  agent: { icon: Bot, fill: "purple.muted", ink: "purple.fg" },
  code: { icon: Code, fill: "gray.muted", ink: "gray.fg" },
  query: { icon: Sigma, fill: "orange.muted", ink: "orange.fg" },
  specialised: { icon: Shield, fill: "yellow.muted", ink: "yellow.fg" },
};

/** The rounded square an engine's icon sits in, in that engine's colour. */
function EngineIcon({
  kind,
  size = 28,
  dimmed = false,
}: {
  kind: EngineKind;
  size?: number;
  dimmed?: boolean;
}) {
  const { icon: Icon, fill, ink } = LOOKS[kind];
  return (
    <Box
      opacity={dimmed ? 0.45 : 1}
      as="span"
      display="grid"
      placeItems="center"
      width={`${size}px`}
      height={`${size}px`}
      borderRadius="md"
      flexShrink={0}
      bg={fill}
      color={ink}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.55)} />
    </Box>
  );
}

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
    <VStack align="stretch" gap={1.5}>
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
          const isOffered = choice.writable && (!choice.needsMicrobatch || isMicrobatchEnabled);
          return (
            <Button
              key={choice.kind}
              variant="outline"
              height="auto"
              minHeight="78px"
              paddingX={1}
              paddingTop={2.5}
              paddingBottom={2}
              flexDirection="column"
              justifyContent="flex-start"
              gap={1.5}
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
                cursor: "not-allowed",
                _hover: { bg: "bg.panel", color: "fg.muted" },
              }}
              aria-pressed={isPicked}
              disabled={disabled || !isOffered}
              onClick={() => {
                if (isOffered) onChange(choice.kind as JudgeEngineKind);
              }}
              data-testid={`engine-${choice.kind}`}
            >
              <EngineIcon kind={choice.kind} dimmed={!isOffered} />
              {choice.label}
            </Button>
          );
        })}
      </SimpleGrid>
      <Text textStyle="xs" color="fg.muted" data-testid="engine-unavailable-note">
        {unavailableEnginesNoteOf({ isMicrobatchEnabled })}
      </Text>
    </VStack>
  );
}
