/** The last seven days beside a row: a line for a pass rate or a score, a strip for labels. */

import { Box, HStack, VisuallyHidden } from "@langwatch/design-system/primitives";
import type { LabelShare } from "@langwatch/evaluation-contract";

type Trend = "up" | "down" | "neutral";

const CHART_WIDTH = 112;
const CHART_HEIGHT = 38;

/** Strip colours by rank, so neighbouring segments always differ. */
const LABEL_COLORS = ["blue.solid", "green.solid", "orange.solid", "purple.solid", "teal.solid"];
const GROUPED_LABEL_COLOR = "gray.emphasized";

const TREND_STROKE: Record<Trend, string> = {
  up: "var(--chakra-colors-green-fg)",
  down: "var(--chakra-colors-red-fg)",
  neutral: "var(--chakra-colors-fg-subtle)",
};

const percent = (share: number) => `${Math.round(share * 100)}%`;

const segmentName = (entry: LabelShare) => (entry.grouped ? "Other labels" : entry.label);

/** One strip, a segment per label sized by share; the hidden list names them for screen readers. */
export const LabelDistribution = ({ labels, name }: { labels: LabelShare[]; name: string }) => (
  <HStack
    as="figure"
    margin={0}
    aria-label={`Label distribution for ${name}`}
    width={`${CHART_WIDTH}px`}
    height={`${CHART_HEIGHT}px`}
    flexShrink={0}
    gap="1px"
    align="center"
  >
    {labels.map((entry, index) => (
      <Box
        key={`${entry.grouped ? "grouped" : "label"}:${entry.label}`}
        aria-hidden="true"
        data-label-share={entry.share}
        title={`${segmentName(entry)}: ${percent(entry.share)} (${entry.count})`}
        flexGrow={entry.share}
        flexBasis={0}
        minWidth={0}
        height="14px"
        borderRadius="xs"
        background={entry.grouped ? GROUPED_LABEL_COLOR : LABEL_COLORS[index % LABEL_COLORS.length]}
      />
    ))}
    <VisuallyHidden as="ul">
      {labels.map((entry) => (
        <li key={`${entry.grouped ? "grouped" : "label"}:${entry.label}`}>
          {`${segmentName(entry)}, ${percent(entry.share)}`}
        </li>
      ))}
    </VisuallyHidden>
  </HStack>
);

/** The week as a line, green going up and red going down; dashed while there is nothing yet. */
export const Sparkline = ({
  points,
  trend,
  name,
}: {
  points: number[];
  trend: Trend;
  name: string;
}) => {
  const width = CHART_WIDTH;
  const height = CHART_HEIGHT;
  const padding = 3;
  const finitePoints = points.filter(Number.isFinite);
  const min = finitePoints.length > 0 ? Math.min(...finitePoints) : 0;
  const max = finitePoints.length > 0 ? Math.max(...finitePoints) : 1;
  const range = max - min || 1;
  const isFlat = finitePoints.length > 0 && max === min;
  const polyline = finitePoints
    .map((point, index) => {
      const x =
        finitePoints.length === 1
          ? width / 2
          : padding + (index / (finitePoints.length - 1)) * (width - padding * 2);
      const y = isFlat
        ? height / 2
        : height - padding - ((point - min) / range) * (height - padding * 2);
      return `${x},${y}`;
    })
    .join(" ");
  const stroke = TREND_STROKE[trend];

  return (
    <Box
      as="figure"
      margin={0}
      aria-label={`Performance trend for ${name}`}
      width={`${width}px`}
      height={`${height}px`}
      flexShrink={0}
    >
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} width="100%" height="100%">
        {finitePoints.length > 1 ? (
          <polyline
            points={polyline}
            fill="none"
            stroke={stroke}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <line
            x1={padding}
            x2={width - padding}
            y1={height / 2}
            y2={height / 2}
            stroke={stroke}
            strokeWidth="2"
            strokeDasharray="3 4"
          />
        )}
      </svg>
    </Box>
  );
};
