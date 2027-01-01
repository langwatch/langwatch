/**
 * One bar per day (or any period), as tall as its share of the busiest or of `max`, over axis
 * labels. An empty day draws no bar, a small one a sliver, and so does a 0 that is a result; a bar
 * may carry a colour, a mark and a click. Spec: specs/daily-bar-chart.feature.
 */
import { Box, HStack, Text, VStack, VisuallyHidden } from "@chakra-ui/react";

import { Tooltip } from "../overlays/tooltip.tsx";

/** One day. `title` is what hover shows: "3 Nov: 4,800 events". */
export interface DailyBar {
  value: number;
  title: string;
  /** A colour token for this bar alone, such as "green.solid"; else the chart's palette. */
  color?: string;
  /** A short name marked at this bar's left edge with a dashed line, such as "v8". */
  marker?: string;
  /** True for a rate or a score, where 0 is an answer: it draws a sliver, not an empty day. */
  isResult?: boolean;
}

export interface DailyBarChartProps {
  bars: readonly DailyBar[];
  /** Labels spread evenly under the bars: the first, middle and last day. */
  axis: readonly string[];
  /** The bar the middle one of three labels names, which it then sits under; else the centre. */
  axisMiddleBar?: number;
  /** What a screen reader hears in place of the bars. */
  summary: string;
  /** Height of the bar area. */
  height?: string;
  colorPalette?: string;
  /** The value that fills the chart, such as 1 for a rate; else the busiest bar's. */
  max?: number;
  /** Makes each bar a button that opens what it counts. */
  onBarClick?: (bar: { index: number }) => void;
  "data-testid"?: string;
}

const SMALLEST_VISIBLE_SHARE = 0.04;

/** Each bar's height as a share of `max` (else the busiest), 0 for a bar with nothing. */
export function dailyBarShares(values: readonly number[], max?: number): number[] {
  const top = max ?? Math.max(0, ...values);
  return values.map((value) =>
    top > 0 && value > 0 ? Math.min(1, Math.max(SMALLEST_VISIBLE_SHARE, value / top)) : 0,
  );
}

function BarMarker({ name }: { name: string }) {
  return (
    <Box
      position="absolute"
      top={0}
      bottom={0}
      left="-2px"
      borderLeftWidth="1px"
      borderLeftStyle="dashed"
      borderColor="fg.muted"
      pointerEvents="none"
      data-testid="daily-bar-marker"
    >
      <Text
        position="absolute"
        top={0}
        left={0}
        paddingX={1}
        textStyle="micro"
        color="fg.muted"
        background="bg.surface"
        whiteSpace="nowrap"
      >
        {name}
      </Text>
    </Box>
  );
}

export function DailyBarChart({
  bars,
  axis,
  axisMiddleBar,
  summary,
  height = "96px",
  colorPalette = "orange",
  max,
  onBarClick,
  "data-testid": testId = "daily-bar-chart",
}: DailyBarChartProps) {
  const shares = dailyBarShares(
    bars.map((bar) => bar.value),
    max,
  );
  const clickable = onBarClick !== undefined;
  return (
    <VStack align="stretch" gap={1.5} data-testid={testId}>
      <VisuallyHidden>{summary}</VisuallyHidden>
      <Box
        aria-hidden={clickable ? undefined : true}
        height={height}
        display="grid"
        gridTemplateColumns={`repeat(${bars.length}, 1fr)`}
        gap="3px"
        alignItems="end"
        borderBottomWidth="1px"
        borderColor="border"
      >
        {bars.map((bar, index) => {
          const share = bar.isResult
            ? Math.max(SMALLEST_VISIBLE_SHARE, shares[index] ?? 0)
            : (shares[index] ?? 0);
          return (
            <Box
              // A day's position is its identity: one bar per day.
              key={index}
              position="relative"
              height="full"
              display="flex"
              alignItems="flex-end"
            >
              {bar.marker && <BarMarker name={bar.marker} />}
              <Tooltip content={bar.title} openDelay={0}>
                <Box
                  as={clickable ? "button" : "div"}
                  width="full"
                  height={`${share * 100}%`}
                  background={share > 0 ? (bar.color ?? `${colorPalette}.solid`) : "transparent"}
                  borderTopRadius="2px"
                  aria-label={bar.title}
                  cursor={clickable ? "pointer" : undefined}
                  _hover={clickable ? { opacity: 0.85 } : undefined}
                  onClick={clickable ? () => onBarClick({ index }) : undefined}
                  data-testid="daily-bar"
                  data-empty={share === 0 || undefined}
                  data-share={share}
                />
              </Tooltip>
            </Box>
          );
        })}
      </Box>
      <HStack justify="space-between" position="relative">
        {axis.map((label, index) => (
          <Text
            key={label}
            textStyle="micro"
            color="fg.muted"
            {...(axisMiddleBar !== undefined && axis.length === 3 && index === 1
              ? {
                  position: "absolute",
                  left: `${((axisMiddleBar + 0.5) / bars.length) * 100}%`,
                  transform: "translateX(-50%)",
                }
              : {})}
          >
            {label}
          </Text>
        ))}
      </HStack>
    </VStack>
  );
}
