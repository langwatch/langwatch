import { Box, VisuallyHidden } from "@langwatch/design-system/primitives";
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
const TICK = { fontSize: TYPE_SCALE_PX.micro, fill: MUTED } as const;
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
      height="280px"
      as="figure"
      margin={0}
      data-testid="models-usage-chart"
    >
      <VisuallyHidden as="figcaption">{chartSummaryOf({ days, byDay })}</VisuallyHidden>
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
            width={72}
            label={{
              value: "USD",
              angle: -90,
              position: "insideLeft",
              style: { ...TICK, textAnchor: "middle" },
            }}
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
          <Legend itemSorter={null} formatter={(name) => hostedModelLabel({ id: String(name) })} />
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
  );
}
