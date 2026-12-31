/**
 * The engine row of How to judge: seven compact tiles, each with its engine's colour. Every tile
 * says on hover or focus what its engine is good for, or why it cannot be picked here.
 */
import { DisabledReason } from "@langwatch/design-system/disabled-reason";
import {
  JudgeEngineMark,
  type JudgeEngineMarkKind,
} from "@langwatch/design-system/judge-engine-mark";
import { Box, Button, Grid } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import {
  ENGINE_CHOICES,
  engineHintOf,
  type EngineTile,
  isEngineOffered,
} from "@langwatch/monitor-contract/draft";
import type { FocusEvent, ReactNode } from "react";

export type EngineKind = EngineTile;

/** The mark a tile draws; Exact checks has the one its evaluators' badges have. */
function markOf(tile: EngineTile): JudgeEngineMarkKind {
  return tile === "exact_checks" ? "query" : tile;
}

/**
 * One row of tiles where the form gives each 62px, else rows of four. Equal tiles, except where a
 * label's longest word needs more ("Specialised").
 */
function tileColumnsOf(count: number) {
  const columnsOf = (tiles: number) => `repeat(${tiles}, minmax(min-content, 1fr))`;
  return {
    gridTemplateColumns: columnsOf(Math.min(count, 4)),
    [`@container (min-width: ${count * 62}px)`]: { gridTemplateColumns: columnsOf(count) },
  };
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

/** A tile with what it says on hover or focus: what its engine is for, or why it is off. */
function HintedTile({
  choice,
  hint,
  isOff,
  onSwitchToBatch,
  children,
}: {
  choice: (typeof ENGINE_CHOICES)[number];
  hint: string;
  isOff: boolean;
  onSwitchToBatch: (() => void) | undefined;
  children: ReactNode;
}) {
  const testId = `engine-hint-${choice.kind}`;
  if (isOff) {
    return (
      <DisabledReason
        label={choice.label}
        reason={hint}
        fix={onSwitchToBatch && { label: "Switch to batch", onFix: onSwitchToBatch }}
        height="full"
        onBlur={keepHintOnTileChange}
        data-testid={testId}
      >
        {children}
      </DisabledReason>
    );
  }
  return (
    <Tooltip content={hint} showArrow positioning={{ placement: "top" }}>
      <Box height="full" data-testid={testId}>
        <Box height="full" onBlur={keepHintOnTileChange}>
          {children}
        </Box>
      </Box>
    </Tooltip>
  );
}

export function EnginePicker({
  value,
  onChange,
  disabled,
  isBatch = false,
  onOpenSpecialised,
  onSwitchToBatch,
  engines,
}: {
  /** Moves the evaluation to batch level, offered on a tile that is off without it. */
  onSwitchToBatch?: (() => void) | undefined;
  /** The engines shown; absent, all of them. */
  engines?: readonly EngineKind[] | undefined;
  /** Whether the evaluation runs at batch level, which Topic clustering needs. */
  isBatch?: boolean;
  value: EngineTile | null;
  onChange: (tile: EngineTile) => void;
  /** Opens the ready-made evaluators where Specialised model is no engine of this form. */
  onOpenSpecialised?: (() => void) | undefined;
  disabled?: boolean;
}) {
  const choices = ENGINE_CHOICES.filter(({ kind }) => !engines || engines.includes(kind));
  return (
    <Box containerType="inline-size" width="full">
      <Grid
        css={tileColumnsOf(choices.length)}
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
            isBatch,
          });
          const hint = engineHintOf({ kind: choice.kind, isBatch });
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
              aria-pressed={isPicked}
              disabled={disabled || !isOffered}
              onClick={() => {
                if (!isOffered) return;
                if (choice.kind === "specialised" && onOpenSpecialised) onOpenSpecialised();
                else onChange(choice.kind);
              }}
              data-testid={`engine-${choice.kind}`}
            >
              <JudgeEngineMark kind={markOf(choice.kind)} dimmed={!isOffered} />
              {choice.label}
            </Button>
          );
          return (
            <HintedTile
              key={choice.kind}
              choice={choice}
              hint={hint}
              isOff={disabled === true || !isOffered}
              onSwitchToBatch={disabled || isOffered ? undefined : onSwitchToBatch}
            >
              {tile}
            </HintedTile>
          );
        })}
      </Grid>
    </Box>
  );
}
