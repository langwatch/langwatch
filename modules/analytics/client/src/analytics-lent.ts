/**
 * Analytics UI lent by token to the screens that filter traces and chart them, and the
 * extension points analytics reads from its peers (§10.1).
 */

import type {
  AnalyticsChartGroup,
  AnalyticsChartSeries,
  FilterField,
} from "@langwatch/analytics-contract";
import { uiTokens } from "@langwatch/module";
import type { ReactNode } from "react";

/** What a screen hands analytics' filter sidebar; it reads the filters from the URL itself. */
export type FilterSidebarProps = { defaultShowFilters?: boolean; hideTopics?: boolean };

export const FilterSidebarToken =
  uiTokens("analytics").component<FilterSidebarProps>("filterSidebar");

/** dashboard's graph types, copied; analytics-browser's drift test pins them equal. */
export type CustomGraphType =
  | "line"
  | "bar"
  | "horizontal_bar"
  | "stacked_bar"
  | "area"
  | "stacked_area"
  | "scatter"
  | "pie"
  | "donnut"
  | "summary"
  | "monitor_graph";

/** dashboard's chart colour sets, copied; analytics-browser's drift test pins them equal. */
export type CustomGraphColorSet =
  | "colors"
  | "positiveNegativeNeutral"
  | "orangeTones"
  | "blueTones"
  | "greenTones"
  | "purpleTones"
  | "yellowTones"
  | "tealTones"
  | "cyanTones"
  | "pinkTones"
  | "grayTones"
  | "redTones";

/** One series of a custom graph: an analytics series with its name and colour. */
export type CustomGraphSeries = AnalyticsChartSeries & {
  name: string;
  colorSet: CustomGraphColorSet;
  increaseIs?: "good" | "bad" | "neutral";
  noDataUrl?: string;
};

/** The graph to draw: dashboard's parsed custom graph input, restated for readers. */
export type CustomGraphInput = {
  startDate?: number;
  endDate?: number;
  graphId: string;
  filters?: Partial<Record<FilterField, string[] | Record<string, string[]>>>;
  excludeOrigins?: string[];
  graphType: CustomGraphType;
  series: CustomGraphSeries[];
  groupBy?: AnalyticsChartGroup;
  groupByKey?: string;
  includePrevious: boolean;
  timeScale: "full" | number;
  connected?: boolean;
  height?: number;
  excludeUnknownBuckets?: boolean;
  monitorGraph?: { disabled?: boolean; isGuardrail?: boolean };
};

/** The title styles a reader may set: a narrow slice of the design system's style object. */
export type CustomGraphTitleProps = { fontSize?: string; color?: string };

/** What a screen hands analytics' lent graph: the graph to draw, and what to show when empty. */
export type CustomGraphProps = {
  input: CustomGraphInput;
  titleProps?: CustomGraphTitleProps;
  emptyState?: ReactNode;
};

export const CustomGraphToken = uiTokens("analytics").component<CustomGraphProps>("customGraph");

/**
 * A pointer a peer kept to a board and one widget on it: ids, and the names as they were.
 * Analytics draws it as links while they exist and as the kept names once they are gone.
 * Never a relation: the board or the widget may have been renamed or deleted since.
 */
export type DashboardPointerProps = {
  boardId: string;
  boardName: string;
  widget?: { id: string; name: string };
};

export const DashboardPointerToken =
  uiTokens("analytics").component<DashboardPointerProps>("dashboardPointer");

/**
 * One LangWatchQL statement replayed over a fixed window and drawn as a chart, for a peer
 * that kept the statement as evidence. Analytics runs it through its own query door as the
 * reader, so what the reader may not see is refused here, not in the peer.
 */
export type LwqlReplayChartProps = {
  /** The statement as it was kept. Values travel as `parameters`, never inside this text. */
  sql: string;
  /** Epoch milliseconds, half-open `[start, end)`: fixed dates that never slide with the clock. */
  window: { start: number; end: number; granularitySeconds: number };
  /** The statement's own named parameter values. */
  parameters?: Readonly<Record<string, string | number | boolean>>;
  /** How the chart is described to a reader who cannot see it. */
  name: string;
  /** Keeps the workbench's note about its table for screen readers only; a peer shows no table. */
  isResultNoteHidden?: boolean;
  /** The value axis title. With none, the chart names the measure from its column in words. */
  yLabel?: string | null;
  /** The other axis title. With none, a time axis stays bare and any other is named in words. */
  xLabel?: string | null;
};

export const LwqlReplayChartToken =
  uiTokens("analytics").component<LwqlReplayChartProps>("lwqlReplayChart");

/**
 * A board's header, where a peer may lend an action beside "Add a widget". An extension
 * point: analytics draws every lender and knows none of them. The board is named as a peer
 * keeps a pointer to it: a stored board by its id, a From LangWatch board by its template id.
 */
export type BoardHeaderActionProps = {
  boardKind: "dashboard" | "template";
  boardId: string;
  /** The id a pointer to this board keeps; a From LangWatch board's is `curated/<templateId>`. */
  boardPointerId: string;
  boardName: string;
  /** How many widgets the board holds; undefined while a stored board's widgets load. */
  widgetCount: number | undefined;
};

export const BoardHeaderActionToken =
  uiTokens("analytics").extension<BoardHeaderActionProps>("boardHeaderAction");

/** A bound parameter a lent query editor offers after `{`; reserved ones bind themselves. */
export type LwqlQueryEditorParameter = Readonly<{
  name: string;
  type?: string;
  description?: string;
  reserved?: boolean;
}>;

/** A refusal drawn in a lent query editor at its place in the statement (1-based). */
export type LwqlQueryEditorMarker = Readonly<{ message: string; line: number; column: number }>;

/**
 * The LangWatchQL editor lent to a peer that keeps one statement of its own: the project's live
 * schema completes views, columns and functions, and the peer's parameters complete after `{`.
 */
export type LwqlQueryEditorProps = {
  projectId: string;
  value: string;
  onChange: (value: string) => void;
  parameters?: readonly LwqlQueryEditorParameter[];
  markers?: readonly LwqlQueryEditorMarker[];
  /** The lines, from 1, drawn as just changed. */
  litLines?: readonly number[];
  invalid?: boolean;
  /** The fewest lines the editor shows; it grows with the statement. */
  minLines?: number;
  ariaLabel?: string;
  /** The ids of the text that describes the statement, such as its refusals. */
  ariaDescribedBy?: string | undefined;
  testId?: string;
};

export const LwqlQueryEditorToken =
  uiTokens("analytics").component<LwqlQueryEditorProps>("lwqlQueryEditor");
