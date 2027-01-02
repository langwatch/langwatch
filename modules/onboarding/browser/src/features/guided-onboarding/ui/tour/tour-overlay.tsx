import { LogoIcon } from "@langwatch/design-system/logo-icon";
/**
 * What the guided tour paints: the lit rectangle over the step's target,
 * Langy's cursor travelling to it, and the caption. Presentational only —
 * nothing here knows about steps advancing; `tour-layer.tsx` is the engine.
 */
import { Box, HStack } from "@langwatch/design-system/primitives";
import { Spotlight, SpotlightCaption } from "@langwatch/design-system/spotlight-tour";
import { useEffect, useState } from "react";

import type { TourHandoff } from "../../behavior/guided-tour-store.ts";
import {
  EASING,
  TOUR_CHROME_Z,
  TOUR_HANDOFF_FADE_MS,
  TOUR_TRAVEL_MS,
  type Point,
  type Rect,
} from "../../model/tour-geometry.ts";
import { readMs, type TourStep } from "../../model/tour-steps.ts";

/** The circle-timer on the Next button. */
function TimerRing({ duration, playKey }: { duration: number; playKey: number }) {
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    setArmed(false);
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => setArmed(true)));
    return () => cancelAnimationFrame(raf);
  }, [playKey]);
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      style={{ transform: "rotate(-90deg)" }}
      aria-hidden="true"
    >
      <circle
        cx={8}
        cy={8}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.25}
        strokeWidth={2.5}
      />
      <circle
        cx={8}
        cy={8}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={armed ? 0 : c}
        style={{ transition: armed ? `stroke-dashoffset ${duration}ms linear` : "none" }}
      />
    </svg>
  );
}

/** The lit rectangle, and the dim over everything else. */
export function TourSpotlight({
  spot,
  spotZ,
  handoff,
}: {
  spot: Rect;
  spotZ: number;
  handoff: TourHandoff;
}) {
  return (
    <Spotlight
      data-testid="tour-spotlight"
      data-handoff={handoff ?? undefined}
      spot={spot}
      zIndex={spotZ}
      travelMs={TOUR_TRAVEL_MS}
      fadeMs={TOUR_HANDOFF_FADE_MS}
      isDeep={handoff !== null}
      isFading={handoff === "fading"}
    />
  );
}

/** Langy's cursor, with its name tag and the click ripple. */
export function TourCursor({
  cursor,
  moves,
  step,
  arrived,
  ripple,
}: {
  cursor: Point;
  moves: number;
  step: TourStep | undefined;
  arrived: boolean;
  ripple: number;
}) {
  return (
    <Box
      data-testid="tour-cursor"
      position="fixed"
      pointerEvents="none"
      zIndex={TOUR_CHROME_Z}
      left={0}
      top={0}
      style={{
        transform: `translate(${cursor.x}px, ${cursor.y}px)`,
        transition: moves > 1 ? `transform ${TOUR_TRAVEL_MS}ms ${EASING}` : "none",
      }}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        style={{ filter: "drop-shadow(0 2px 3px var(--chakra-colors-bg-scrim))" }}
        aria-hidden="true"
      >
        <path
          d="M5.5 3.2L19.2 11.4c.5.3.4 1-.2 1.2l-5.7 1.6c-.2.05-.35.2-.42.38l-2 5.5c-.22.6-1.08.58-1.26-.04L5 4.1c-.15-.55.4-1.05.9-.9z"
          fill="var(--chakra-colors-accent-solid)"
          stroke="var(--chakra-colors-bg-card)"
          strokeWidth="1.4"
        />
      </svg>
      <HStack
        as="span"
        display="inline-flex"
        marginLeft={3}
        gap={1}
        borderRadius="full"
        background="accent.solid"
        paddingX={2}
        paddingY={0.5}
        textStyle="micro"
        fontWeight="semibold"
        color="orange.contrast"
        boxShadow="md"
      >
        Langy
      </HStack>
      {step?.click && (
        <Box
          key={ripple}
          position="absolute"
          top="-8px"
          left="-8px"
          width="32px"
          height="32px"
          borderRadius="full"
          borderWidth="2px"
          borderStyle="solid"
          borderColor="accent.solid"
          opacity={arrived ? 0.6 : 0}
          animation={arrived ? "ping 1s cubic-bezier(0, 0, 0.2, 1) 1" : undefined}
        />
      )}
    </Box>
  );
}

/** The step's words, with back, skip and next. */
export function TourCaption({
  caption,
  step,
  stepIndex,
  steps,
  onBack,
  onSkip,
  onNext,
}: {
  caption: Point;
  step: TourStep;
  stepIndex: number;
  steps: readonly TourStep[];
  onBack: () => void;
  onSkip: () => void;
  onNext: () => void;
}) {
  return (
    <SpotlightCaption
      data-testid="tour-caption"
      at={caption}
      mark={
        <Box
          as="span"
          marginTop="1px"
          display="flex"
          width="24px"
          height="24px"
          flexShrink={0}
          alignItems="center"
          justifyContent="center"
        >
          <LogoIcon height={22} />
        </Box>
      }
      stepIndex={stepIndex}
      stepCount={steps.length}
      nextMark={<TimerRing duration={readMs(step.text)} playKey={stepIndex} />}
      onBack={onBack}
      onSkip={onSkip}
      onNext={onNext}
    >
      {step.text}
    </SpotlightCaption>
  );
}
