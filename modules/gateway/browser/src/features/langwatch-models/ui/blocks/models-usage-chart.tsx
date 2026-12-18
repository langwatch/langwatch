import { Box, Text, VisuallyHidden } from "@langwatch/design-system/primitives";
import { TYPE_SCALE_PX } from "@langwatch/design-system/typography";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { hostedModelColourVar, hostedModelLabel } from "../../model/hosted-model-look.ts";
import {
  chartModelsOf,
  chartRowsOf,
  chartSummaryOf,
  type DayRow,
} from "../../model/usage-chart-data.ts";
import { dayTickText, usdAxisText, usdText } from "../../model/usage-figures.ts";

const MUTED = "var(--chakra-colors-fg-muted)";
/** As a style: the page's own CSS wins over the attribute a bare `fontSize` becomes. */
const TICK = { style: { fontSize: TYPE_SCALE_PX.micro }, fill: MUTED } as const;
const TOOLTIP_STYLE = {
  background: "var(--chakra-colors-bg-panel)",
  border: "1px solid var(--chakra-colors-border)",
  borderRadius: 6,
  color: "var(--chakra-colors-fg)",
  fontSize: TYPE_SCALE_PX.caption,
} as const;
const TOOLTIP_TEXT = { color: "var(--chakra-colors-fg)" } as const;

/** Spend per day, stacked by model. A day with no usage is a gap, never a zero-height bar. */
export function ModelsUsageChart({
  days,
  byDay,
}: {
  days: readonly string[];
  byDay: readonly DayRow[];
}) {
  const models = chartModelsOf({ byDay });
  return (
    <Box
      borderWidth="1px"
      borderColor="border.subtle"
      borderRadius="lg"
      padding={3}
      display="flex"
      flexDirection="column"
      gap={2}
      height="300px"
      as="figure"
      margin={0}
      data-testid="models-usage-chart"
    >
      <figcaption>
        <Text fontSize="xs" color="fg.muted">
          Spend per day, in USD
        </Text>
        <VisuallyHidden>{chartSummaryOf({ days, byDay })}</VisuallyHidden>
      </figcaption>
      <Box flex={1} minHeight={0}>
        <ResponsiveContainer
          width="100%"
          height="100%"
          initialDimension={{ width: 640, height: 240 }}
        >
          <BarChart
            data={[...chartRowsOf({ days, byDay })]}
            margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
          >
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--chakra-colors-border-subtle)"
              vertical={false}
            />
            <XAxis
              dataKey="day"
              tick={TICK}
              tickFormatter={(day: string) => dayTickText({ day })}
              minTickGap={24}
            />
            <YAxis
              tick={TICK}
              tickFormatter={(value: number) => usdAxisText({ usd: value })}
              // As wide as its longest label: a spend may be millionths of a dollar or thousands.
              width="auto"
            />
            <Tooltip
              itemSorter={(item) => models.indexOf(String(item.dataKey))}
              formatter={(value, name) => [
                usdText({ usd: Number(value) }),
                hostedModelLabel({ id: String(name) }),
              ]}
              labelFormatter={(label) => dayTickText({ day: String(label ?? "") })}
              cursor={{ fill: "var(--chakra-colors-bg-muted)" }}
              contentStyle={TOOLTIP_STYLE}
              labelStyle={TOOLTIP_TEXT}
              itemStyle={TOOLTIP_TEXT}
            />
            <Legend
              itemSorter={null}
              formatter={(name) => (
                <span style={TOOLTIP_TEXT}>{hostedModelLabel({ id: String(name) })}</span>
              )}
            />
            {models.map((model) => (
              <Bar
                key={model}
                dataKey={model}
                stackId="spend"
                fill={hostedModelColourVar({ id: model })}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </Box>
    </Box>
  );
}
