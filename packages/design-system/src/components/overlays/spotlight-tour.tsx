/**
 * A short tour of a page: everything is dimmed but one part at a time, with a few words beside it.
 * It moves only when asked to, and Escape, Skip or a click beside the words end it.
 * @see packages/design-system/specs/spotlight-tour.feature
 */
import { Box, chakra, HStack, Portal, Text } from "@chakra-ui/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  captionPointOf,
  litRectOf,
  type SpotlightPoint,
  type SpotlightRect,
} from "./spotlight-geometry.ts";

/** Above the drawers and the docked panel, below menus and dialogs. */
const SPOTLIGHT_Z = 1550;
const CAPTION_Z = 1700;
const CAPTION_WIDTH = 340;
const EASING = "cubic-bezier(0.45, 0, 0.2, 1)";

/** The lit rectangle, and the dim over everything else. */
export function Spotlight({
  spot,
  zIndex = SPOTLIGHT_Z,
  travelMs = 350,
  isDeep = false,
  isFading = false,
  fadeMs = 0,
  ...rest
}: {
  spot: SpotlightRect;
  zIndex?: number;
  /** How long it takes to reach the next part. */
  travelMs?: number;
  /** Dims the rest more, for a part that stays lit once the tour is over. */
  isDeep?: boolean;
  isFading?: boolean;
  fadeMs?: number;
  "data-testid"?: string;
  "data-handoff"?: string | undefined;
}) {
  const moves = ["left", "top", "width", "height"].map((side) => `${side} ${travelMs}ms ${EASING}`);
  const dim = isDeep ? "tour-dim-lit" : "tour-dim";
  return (
    <Box
      position="fixed"
      pointerEvents="none"
      borderRadius="xl"
      _motionReduce={{ transition: "none!" }}
      style={{
        zIndex,
        left: spot.x,
        top: spot.y,
        width: spot.w,
        height: spot.h,
        boxShadow: `0 0 0 200vmax var(--chakra-colors-takeover-${dim})`,
        opacity: isFading ? 0 : 1,
        transition: [...moves, `box-shadow ${travelMs}ms ease`, `opacity ${fadeMs}ms ease`].join(
          ", ",
        ),
      }}
      {...rest}
    />
  );
}

/** The words beside the lit part, with back, skip and next. */
export function SpotlightCaption({
  at,
  label,
  mark,
  children,
  stepIndex,
  stepCount,
  nextLabel = "Next",
  nextMark,
  onBack,
  onSkip,
  onNext,
  ...rest
}: {
  at: SpotlightPoint;
  /** What a screen reader calls the box, for a tour that takes the focus. */
  label?: string;
  /** Who is speaking, left of the words. */
  mark?: ReactNode;
  children: ReactNode;
  stepIndex: number;
  stepCount: number;
  nextLabel?: string;
  nextMark?: ReactNode;
  onBack: () => void;
  onSkip: () => void;
  onNext: () => void;
  "data-testid"?: string;
}) {
  const hasBack = stepIndex > 0;
  const next = useRef<HTMLButtonElement>(null);
  const takesFocus = label !== undefined;
  useEffect(() => {
    if (!takesFocus) return;
    const before = document.activeElement;
    next.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [takesFocus]);
  return (
    <Box
      position="fixed"
      zIndex={CAPTION_Z}
      width={`${CAPTION_WIDTH}px`}
      maxWidth="calc(100vw - 16px)"
      borderRadius="2xl"
      borderWidth="1px"
      borderStyle="solid"
      borderColor="border"
      background="bg.card"
      padding={4}
      boxShadow="2xl"
      style={{ left: at.x, top: at.y }}
      {...(takesFocus ? { role: "dialog", "aria-label": label } : {})}
      {...rest}
    >
      <HStack align="start" gap={2.5} aria-live="polite">
        {mark}
        <Text textStyle="bodySm">{children}</Text>
      </HStack>
      <HStack marginTop={3} justify="space-between">
        <chakra.button
          type="button"
          onClick={onBack}
          disabled={!hasBack}
          aria-label={hasBack ? "Back one step" : undefined}
          display="flex"
          alignItems="center"
          gap={0.5}
          borderRadius="md"
          paddingX={1}
          paddingY={0.5}
          textStyle="micro"
          color="fg.subtle"
          cursor={hasBack ? "pointer" : "default"}
          _hover={hasBack ? { background: "bg.muted", color: "fg.muted" } : undefined}
        >
          {hasBack && <ChevronLeft size={11} aria-hidden="true" />}
          {stepIndex + 1} of {stepCount}
        </chakra.button>
        <HStack gap={1.5}>
          <chakra.button
            type="button"
            onClick={onSkip}
            cursor="pointer"
            borderRadius="lg"
            paddingX={2.5}
            paddingY={1.5}
            textStyle="caption"
            fontWeight="medium"
            color="fg.muted"
            _hover={{ background: "bg.muted", color: "fg" }}
          >
            Skip
          </chakra.button>
          <chakra.button
            ref={next}
            type="button"
            onClick={onNext}
            display="flex"
            alignItems="center"
            gap={1.5}
            cursor="pointer"
            borderRadius="lg"
            background="fg"
            color="fg.inverted"
            paddingX={3}
            paddingY={1.5}
            textStyle="caption"
            fontWeight="semibold"
            _hover={{ opacity: 0.9 }}
          >
            {nextMark}
            {nextLabel}
            {nextLabel === "Next" && <ChevronRight size={13} aria-hidden="true" />}
          </chakra.button>
        </HStack>
      </HStack>
    </Box>
  );
}

/** One part of the page, found by its `data-tour`, and what is said of it. */
export type SpotlightStep = Readonly<{ target: string; text: string }>;

const elementOf = (target: string) =>
  document.querySelector<HTMLElement>(`[data-tour="${target}"]`);

/** Brings the part into view and follows it while the page moves under it. */
function useSpot(target: string | undefined): SpotlightRect | undefined {
  const [spot, setSpot] = useState<SpotlightRect | undefined>(undefined);
  useLayoutEffect(() => {
    const element = target === undefined ? null : elementOf(target);
    if (!element) return;
    const isTall = element.getBoundingClientRect().height > window.innerHeight * 0.8;
    element.scrollIntoView({ block: isTall ? "start" : "nearest" });
    const read = () => setSpot(litRectOf({ box: element.getBoundingClientRect(), view: window }));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    window.addEventListener("resize", read);
    window.addEventListener("scroll", read, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", read);
      window.removeEventListener("scroll", read, { capture: true });
    };
  }, [target]);
  return spot;
}

export function SpotlightTour({
  label,
  steps,
  onClose,
}: {
  /** The tour's name, for a screen reader. */
  label: string;
  /** A part that is not on the page is left out. */
  steps: readonly SpotlightStep[];
  /** Said once, however the tour ends. */
  onClose: () => void;
}) {
  const [shown, setShown] = useState<readonly SpotlightStep[]>([]);
  const [index, setIndex] = useState(0);
  useLayoutEffect(() => {
    setShown(steps.filter(({ target }) => elementOf(target) !== null));
  }, [steps]);
  const step = shown[index];
  const spot = useSpot(step?.target);
  const isLast = index === shown.length - 1;

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!step || !spot) return null;
  return (
    <Portal>
      <Box
        position="fixed"
        inset={0}
        zIndex={SPOTLIGHT_Z}
        onClick={onClose}
        data-testid="spotlight-tour-away"
      />
      <Spotlight spot={spot} data-testid="spotlight-tour-spot" />
      <SpotlightCaption
        at={captionPointOf({ spot, view: window, width: CAPTION_WIDTH })}
        label={label}
        stepIndex={index}
        stepCount={shown.length}
        nextLabel={isLast ? "Done" : "Next"}
        onBack={() => setIndex(index - 1)}
        onSkip={onClose}
        onNext={isLast ? onClose : () => setIndex(index + 1)}
        data-testid="spotlight-tour"
      >
        {step.text}
      </SpotlightCaption>
    </Portal>
  );
}
