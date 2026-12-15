import { EmptyValue } from "@langwatch/design-system/empty-value";
import { formatMilliseconds } from "@langwatch/design-system/format-milliseconds";
import { Badge, HStack, Table, Text, VisuallyHidden } from "@langwatch/design-system/primitives";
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
import { PanelTable } from "./panel-table.tsx";

const NOT_REPORTED = "Not reported";

/** Plain sentence-case headings: the design system's table heads are small capitals. */
const PLAIN = { textTransform: "none", letterSpacing: "normal" } as const;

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
      <Table.ColumnHeader scope="row" fontWeight="normal" whiteSpace="normal" {...PLAIN}>
        {row.metric.label}{" "}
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
  last,
}: {
  label: string;
  /** The table's last row: no rule under its label either. */
  last?: boolean;
  columns: CompareColumn[];
  /** The cell's content, or undefined when the run does not say. */
  render: (column: CompareColumn) => ReactNode | undefined;
}) {
  return (
    <Table.Row>
      <Table.ColumnHeader
        scope="row"
        fontWeight="normal"
        whiteSpace="normal"
        borderBottomWidth={last ? 0 : undefined}
        {...PLAIN}
      >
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

const itemsOf = (column: CompareColumn) => {
  if (column.cells === undefined) return undefined;
  if (column.plain) return <Value>{column.cells.toLocaleString("en-US")}</Value>;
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
}: {
  columns: CompareColumn[];
  rows: CompareRows;
  hrefOf: (id: string) => string;
  nowMs: number;
}) {
  const scores = [...(rows.primary ? [rows.primary] : []), ...rows.others];
  return (
    <PanelTable aria-label="Experiments side by side" tableLayout="fixed" width="full">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeader width="220px">
            <VisuallyHidden>Measure</VisuallyHidden>
          </Table.ColumnHeader>
          {columns.map((column) => (
            <Table.ColumnHeader key={column.id} verticalAlign="top" {...PLAIN}>
              <ExperimentCompareHead column={column} href={hrefOf(column.id)} nowMs={nowMs} />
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
        <FactRow label="Items" columns={columns} render={itemsOf} />
        <FactRow label="Dataset" columns={columns} render={(column) => column.dataset.name} last />
      </Table.Body>
    </PanelTable>
  );
}
