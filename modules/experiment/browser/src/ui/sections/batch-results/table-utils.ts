/**
 * Shared utilities for batch evaluation result tables
 */
import type { SystemStyleObject } from "@langwatch/design-system/primitives";
import type { ColumnDefTemplate } from "@tanstack/react-table";
import type React from "react";

import { getImageUrl } from "./presentation.tsx";

/**
 * Calculate minimum table width based on column counts
 * Row number (40) + dataset cols (210 each) + target cols (300 each)
 * + comparison winner cols (240 each — see ComparisonWinnerCell).
 */
export const calculateMinTableWidth = (
  datasetColCount: number,
  targetColCount: number,
  comparisonColCount = 0,
): number => {
  return 40 + datasetColCount * 210 + targetColCount * 300 + comparisonColCount * 240;
};

/**
 * Shared table styling used by both single run and comparison tables
 */
export const getTableStyles = (minTableWidth: number): SystemStyleObject => ({
  "& table": {
    width: "100%",
    minWidth: `${minTableWidth}px`,
    borderCollapse: "collapse",
  },
  "& th": {
    position: "sticky",
    top: 0,
    background: "var(--chakra-colors-bg-panel)",
    borderBottom: "1px solid var(--chakra-colors-border)",
    padding: "8px 12px",
    textAlign: "left",
    textStyle: "caption",
    fontWeight: "semibold",
    color: "var(--chakra-colors-fg-muted)",
    whiteSpace: "nowrap",
    zIndex: 1,
  },
  "& td": {
    borderBottom: "1px solid var(--chakra-colors-border-muted)",
    padding: "12px",
    verticalAlign: "top",
    textStyle: "bodySm",
  },
  // First column (row number) should stay small
  "& td:first-of-type": {
    minWidth: "40px",
    width: "40px",
  },
  "& tr:hover td": {
    background: "var(--chakra-colors-bg-muted)",
  },
  // A row another part of the page took the reader to, such as a dot on the metrics strip
  "& tr[data-highlighted] td": {
    background: "var(--chakra-colors-bg-emphasized)",
  },
  "& td:hover .cell-action-btn": {
    opacity: 1,
  },
});

/**
 * Infer column type from a value for display purposes.
 * Handles native types and string-encoded values (booleans, numbers, images).
 */
export const inferColumnType = (value: unknown): string => {
  if (value === null || value === undefined) return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "object") {
    return isChatMessageList(value) ? "chat_messages" : "json";
  }
  if (typeof value === "string") return inferStringColumnType(value.trim());
  return "string";
};

const isChatMessageList = (value: object): boolean => {
  if (!Array.isArray(value) || value.length === 0) return false;
  const first: unknown = value[0];
  // Must verify first element is actually an object before using 'in' operator
  if (typeof first !== "object" || first === null) return false;
  return "role" in first;
};

const inferStringColumnType = (trimmed: string): string => {
  if (trimmed === "") return "string";
  if (getImageUrl(trimmed)) return "image";
  if (trimmed === "true" || trimmed === "false") return "boolean";
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return "number";
  return "string";
};

/**
 * Draws a column's header or cell. Called, not mounted as a component type the way `flexRender`
 * does: the columns are rebuilt on every new result, and a new type would remount every cell.
 */
export const renderColumnTemplate = <TProps extends object>(
  template: ColumnDefTemplate<TProps> | undefined,
  props: TProps,
): React.ReactNode => (typeof template === "function" ? template(props) : template);
