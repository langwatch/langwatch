/**
 * The engine row of How to judge: seven compact tiles, each with its engine's colour. Specialised
 * model opens the drawer that sets those evaluators up; Deterministic is dimmed where the
 * micro-batch does not run, Topic clustering away from batch level. Hovering a tile says why.
 */
import { Box, Button, SimpleGrid } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Brain, Code, ScanFace, Shapes, Shield, Sigma, Zap, type LucideIcon } from "lucide-react";

import {
  ENGINE_CHOICES,
  engineHintOf,
  isEngineOffered,
  type JudgeEngineKind,
} from "../../model/online-evaluation-judge.ts";

type EngineKind = (typeof ENGINE_CHOICES)[number]["kind"];

/** Each engine's icon, its chip fill and its icon colour. */
const LOOKS: Readonly<Record<EngineKind, { icon: LucideIcon; fill: string; ink: string }>> = {
  llm_judge: { icon: Brain, fill: "blue.muted", ink: "blue.fg" },
  decision: { icon: Zap, fill: "teal.muted", ink: "teal.fg" },
  code: { icon: Code, fill: "gray.muted", ink: "gray.fg" },
  query: { icon: Sigma, fill: "orange.muted", ink: "orange.fg" },
  pii: { icon: ScanFace, fill: "pink.muted", ink: "pink.fg" },
  topics: { icon: Shapes, fill: "purple.muted", ink: "purple.fg" },
  specialised: { icon: Shield, fill: "yellow.muted", ink: "yellow.fg" },
};

/** The rounded square an engine's icon sits in, in that engine's colour. */
function EngineIcon({
  kind,
  size = 24,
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
  isBatch = false,
  onOpenDrawer,
}: {
  /** Whether the evaluation runs at batch level, which Topic clustering needs. */
  isBatch?: boolean;
  value: JudgeEngineKind | null;
  onChange: (engine: JudgeEngineKind) => void;
  /** Opens the drawer for the engines this editor does not write (Specialised model). */
  onOpenDrawer: () => void;
  disabled?: boolean;
  /** Whether the project runs the micro-batch, which the deterministic engine runs on. */
  isMicrobatchEnabled?: boolean;
}) {
  return (
    <SimpleGrid
      columns={{ base: 4, md: 7 }}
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
        const isOffered = isEngineOffered({
          needs: choice.needs,
          isMicrobatchEnabled,
          isBatch,
        });
        const hint = engineHintOf({ kind: choice.kind, isMicrobatchEnabled, isBatch });
        const tile = (
          <Button
            variant="outline"
            height="full"
            width="full"
            paddingX={1}
            paddingTop="7px"
            paddingBottom="6px"
            flexDirection="column"
            justifyContent="flex-start"
            gap={1}
            whiteSpace="normal"
            borderRadius="md"
            bg="bg.panel"
            borderColor={isPicked ? "orange.solid" : "border"}
            borderStyle={value === null ? "dashed" : "solid"}
            outline={isPicked ? "1px solid" : "none"}
            outlineColor="orange.solid"
            color={isPicked ? "fg" : "fg.muted"}
            fontWeight={isPicked ? "medium" : "normal"}
            textStyle="xs"
            lineHeight="14px"
            hyphens="auto"
            textAlign="center"
            _hover={{ bg: "bg.subtle", color: "fg" }}
            _disabled={{
              opacity: 1,
              cursor: "not-allowed",
              _hover: { bg: "bg.panel", color: "fg.muted" },
            }}
            aria-pressed={choice.opensDrawer ? undefined : isPicked}
            disabled={disabled || !isOffered}
            onClick={() => {
              if (!isOffered) return;
              if (choice.opensDrawer) onOpenDrawer();
              else onChange(choice.kind);
            }}
            data-testid={`engine-${choice.kind}`}
          >
            <EngineIcon kind={choice.kind} dimmed={!isOffered} />
            {choice.label}
          </Button>
        );
        if (hint === undefined)
          return (
            <Box key={choice.kind} height="full">
              {tile}
            </Box>
          );
        return (
          <Tooltip key={choice.kind} content={hint} showArrow>
            <Box height="full" data-testid={`engine-hint-${choice.kind}`}>
              {tile}
            </Box>
          </Tooltip>
        );
      })}
    </SimpleGrid>
  );
}
