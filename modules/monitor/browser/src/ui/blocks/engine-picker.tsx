/**
 * The engine row of How to judge: seven compact tiles, each with its engine's colour. Every tile
 * says on hover or focus what its engine is good for, or why it cannot be picked here.
 * Specialised model opens a drawer.
 */
import { Box, Button, Grid } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Brain, Code, ScanFace, Shapes, Shield, Sigma, Zap, type LucideIcon } from "lucide-react";
import type { FocusEvent } from "react";

import {
  ENGINE_CHOICES,
  engineHintOf,
  isEngineOffered,
  type JudgeEngineKind,
} from "../../model/online-evaluation-judge.ts";

export type EngineKind = (typeof ENGINE_CHOICES)[number]["kind"];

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

/** Equal tiles, except where a label's longest word needs more ("Deterministic"). */
function tileColumnsOf(count: number) {
  return {
    base: `repeat(${Math.min(count, 4)}, minmax(min-content, 1fr))`,
    md: `repeat(${count}, minmax(min-content, 1fr))`,
  };
}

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

/**
 * Focus moving from tile to tile: the next tile's tooltip closes this one's as it opens. Were this
 * one to close on its own blur, its close would also reach the tooltip just opened.
 */
function keepHintOnTileChange(event: FocusEvent<HTMLElement>): void {
  if (event.currentTarget.closest("fieldset")?.contains(event.relatedTarget)) {
    event.preventDefault();
  }
}

export function EnginePicker({
  value,
  onChange,
  disabled,
  isMicrobatchEnabled = false,
  isBatch = false,
  onOpenDrawer,
  engines,
}: {
  /** The engines shown; absent, all of them. */
  engines?: readonly EngineKind[] | undefined;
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
  const choices = ENGINE_CHOICES.filter(({ kind }) => !engines || engines.includes(kind));
  return (
    <Grid
      templateColumns={tileColumnsOf(choices.length)}
      gap={1.5}
      as="fieldset"
      border="none"
      padding={0}
      margin={0}
      minWidth={0}
      aria-label="How to judge"
      data-testid="engine-picker"
    >
      {choices.map((choice) => {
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
            minHeight="66px"
            paddingY={1.5}
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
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
            textAlign="center"
            _hover={{ bg: "bg.subtle", color: "fg" }}
            _disabled={{
              opacity: 1,
              pointerEvents: "none",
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
        const isOff = disabled || !isOffered;
        return (
          <Tooltip key={choice.kind} content={hint} showArrow positioning={{ placement: "top" }}>
            <Box height="full" data-testid={`engine-hint-${choice.kind}`}>
              <Box
                height="full"
                borderRadius="md"
                cursor={isOff ? "not-allowed" : undefined}
                onBlur={keepHintOnTileChange}
                // A disabled button takes no focus or hover, so its wrapper does.
                {...(isOff
                  ? { tabIndex: 0, role: "group", "aria-label": `${choice.label}. ${hint}` }
                  : {})}
              >
                {tile}
              </Box>
            </Box>
          </Tooltip>
        );
      })}
    </Grid>
  );
}
