/**
 * A part of the form lit while it holds what Langy wrote, with Keep and Undo.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { Box, Button, Flex, HStack, Text } from "@langwatch/design-system/primitives";
import { Sparkles } from "lucide-react";
import { type ReactNode, useRef } from "react";

import type { LangyMark } from "../../behavior/langy/langy-marks.ts";

export function LangyLight({
  mark,
  label,
  words,
  testId,
  children,
}: {
  mark: LangyMark;
  /** The part of the form, such as "Name". */
  label: string;
  /** Set for a part as wide as the form: what Langy did, on a row of its own below it. */
  words?: string;
  testId: string;
  children: ReactNode;
}) {
  const part = useRef<HTMLDivElement>(null);
  const { isLit } = mark;
  // The pressed button goes, so the focus stays on the part it was about.
  const press = (act: () => void) => () => {
    part.current?.focus();
    act();
  };
  const buttons = (
    <HStack gap={1} flexShrink={0}>
      <Button size="2xs" variant="ghost" aria-label={`Undo ${label}`} onClick={press(mark.undo)}>
        Undo
      </Button>
      <Button
        size="2xs"
        variant="outline"
        colorPalette="purple"
        aria-label={`Keep ${label}`}
        onClick={press(mark.keep)}
      >
        Keep
      </Button>
    </HStack>
  );
  // The same box lit or not, so a field being typed in keeps its focus when the light goes.
  // The row is added inside the fieldset's only child: Chromium stops drawing a size container
  // in a fieldset that gets a child of its own.
  return (
    <Box
      ref={part}
      tabIndex={-1}
      as="fieldset"
      aria-label={label}
      minWidth={0}
      borderRadius="md"
      outline="1px solid transparent"
      _focus={{ outlineColor: "transparent" }}
      _focusVisible={{
        outline: "2px solid",
        outlineColor: "purple.focusRing",
        outlineOffset: "3px",
      }}
      css={{
        "&[data-lit]": { outlineColor: "purple.emphasized", outlineOffset: "3px" },
      }}
      data-lit={isLit ? "" : undefined}
      data-testid={testId}
    >
      <Flex
        direction={words ? "column" : "row"}
        align={words ? "stretch" : "center"}
        gap={words ? 0 : 2}
        minWidth={0}
      >
        {children}
        {isLit && !words && buttons}
        {isLit && words && (
          <HStack gap={2} paddingX={3} paddingBottom={2}>
            <Box color="purple.fg" display="inline-flex" flexShrink={0}>
              <Sparkles size={14} aria-hidden />
            </Box>
            <Text as="output" aria-live="polite" textStyle="sm" color="fg.muted" flex={1}>
              {words}
            </Text>
            {buttons}
          </HStack>
        )}
      </Flex>
    </Box>
  );
}
