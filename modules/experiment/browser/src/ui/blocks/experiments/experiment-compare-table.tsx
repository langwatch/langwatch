import { EmptyValue } from "@langwatch/design-system/empty-value";
import { formatMilliseconds } from "@langwatch/design-system/format-milliseconds";
import {
  Badge,
  Box,
  HStack,
  Table,
  Text,
  VisuallyHidden,
} from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import type { CompareColumn } from "../../../model/experiments/experiment-compare-column.ts";
import type {
  CompareRows,
  CompareScoreRow,
} from "../../../model/experiments/experiment-compare-rows.ts";
import {
  formatMetricValue,
  formatUsd,
  metricNoun,
} from "../../../model/experiments/experiment-list-format.ts";
import { plural } from "../../../model/experiments/plural.ts";
import { ExperimentCompareHead } from "./experiment-compare-head.tsx";

const NOT_REPORTED = "Not reported";

/**
 * The panel table's look, but every cell keeps its own left padding (the panel's first-cell rule
 * would pull the first column's values left of its heading) and labels share the values' size.
 */
const GRID_CSS = {
  "& th, & td": {
    paddingY: "6px",
    verticalAlign: "top",
    borderColor: "var(--chakra-colors-border-muted)",
  },
  "& th": { textTransform: "none", letterSpacing: "normal" },
  "& thead th": {
    fontSize: "xs",
    fontWeight: "medium",
    color: "var(--chakra-colors-fg-muted)",
    verticalAlign: "bottom",
  },
  "& tbody th": {
    textStyle: "bodySm",
    fontWeight: "normal",
    color: "var(--chakra-colors-fg-muted)",
  },
  "& td": { textStyle: "bodySm" },
  "& th:first-of-type": { paddingLeft: 0 },
  "& tbody tr:last-of-type th, & tbody tr:last-of-type td": { borderBottomWidth: 0 },
};

function Value({ children }: { children: ReactNode }) {
  return (
    <Text as="span" fontVariantNumeric="tabular-nums">
      {children}
    </Text>
  );
}

function ScoreCell({ row, column }: { row: CompareScoreRow; column: CompareColumn }) {
  const value = row.values[column.id];
  if (value === undefined) return <EmptyValue label={NOT_REPORTED} />;
  const best = row.verdict?.status === "best" && row.verdict.bestIds.includes(column.id);
  return (
    <HStack gap={2}>
      <Value>{formatMetricValue({ metric: row.metric, value })}</Value>
      {best && (
        <Badge size="sm" colorPalette="green">
          Best
        </Badge>
      )}
    </HStack>
  );
}

function ScoreRow({ row, columns }: { row: CompareScoreRow; columns: CompareColumn[] }) {
  return (
    <Table.Row>
      <Table.ColumnHeader scope="row" whiteSpace="normal">
        {row.metric.label}
        {row.ambiguous ? ` (${row.metric.evaluatorId})` : ""}{" "}
        <Text as="span" color="fg.muted">
          {metricNoun(row.metric)}
        </Text>
      </Table.ColumnHeader>
      {columns.map((column) => (
        <Table.Cell key={column.id}>
          <ScoreCell row={row} column={column} />
        </Table.Cell>
      ))}
    </Table.Row>
  );
}

function FactRow({
  label,
  columns,
  render,
}: {
  label: string;
  columns: CompareColumn[];
  /** The cell's content, or undefined when the run does not say. */
  render: (column: CompareColumn) => ReactNode | undefined;
}) {
  return (
    <Table.Row>
      <Table.ColumnHeader scope="row" whiteSpace="normal">
        {label}
      </Table.ColumnHeader>
      {columns.map((column) => {
        const content = column.state === "ready" ? render(column) : undefined;
        return (
          <Table.Cell key={column.id}>
            {content === undefined ? <EmptyValue label="Not recorded" /> : content}
          </Table.Cell>
        );
      })}
    </Table.Row>
  );
}

const costOf = (column: CompareColumn) =>
  column.costUsd === undefined ? undefined : <Value>{formatUsd(column.costUsd)}</Value>;

const latencyOf = (column: CompareColumn) =>
  column.latencyMs === undefined ? undefined : (
    <Value>{formatMilliseconds(column.latencyMs)}</Value>
  );

const itemsOf = ({ column, scoreKey }: { column: CompareColumn; scoreKey: string | undefined }) => {
  if (column.cells === undefined) return undefined;
  const decided = scoreKey === undefined ? undefined : column.scores[scoreKey]?.decided;
  if (column.plain) {
    const cells = column.cells.toLocaleString("en-US");
    return (
      <Value>
        {decided !== undefined && decided !== column.cells
          ? `${cells}, ${decided.toLocaleString("en-US")} scored`
          : cells}
      </Value>
    );
  }
  return (
    <Text as="span" title="Cells over targets and repeats, not items">
      {plural({ count: column.cells, noun: "cell" })}
      {column.targets > 1 ? `, ${plural({ count: column.targets, noun: "target" })}` : ""}
    </Text>
  );
};

/** One column per experiment, one row per thing that decides; a dash where a run says nothing. */
export function ExperimentCompareTable({
  columns,
  rows,
  hrefOf,
  nowMs,
  onRetry,
}: {
  columns: CompareColumn[];
  rows: CompareRows;
  hrefOf: (id: string) => string;
  nowMs: number;
  onRetry: (id: string) => void;
}) {
  const scores = [...(rows.primary ? [rows.primary] : []), ...rows.others];
  return (
    <Box overflowX="auto">
      <Table.Root
        size="sm"
        variant="line"
        aria-label="Experiments side by side"
        tableLayout="fixed"
        width="full"
        css={GRID_CSS}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader width="220px">
              <VisuallyHidden>Measure</VisuallyHidden>
            </Table.ColumnHeader>
            {columns.map((column) => (
              <Table.ColumnHeader key={column.id}>
                <ExperimentCompareHead
                  column={column}
                  href={hrefOf(column.id)}
                  nowMs={nowMs}
                  onRetry={() => onRetry(column.id)}
                />
              </Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {scores.map((row) => (
            <ScoreRow key={row.key} row={row} columns={columns} />
          ))}
          <FactRow label="Cost" columns={columns} render={costOf} />
          <FactRow label="Latency per item" columns={columns} render={latencyOf} />
          <FactRow
            label="Items"
            columns={columns}
            render={(column) => itemsOf({ column, scoreKey: rows.primary?.key })}
          />
          <FactRow label="Dataset" columns={columns} render={(column) => column.dataset.name} />
        </Table.Body>
      </Table.Root>
    </Box>
  );
}
