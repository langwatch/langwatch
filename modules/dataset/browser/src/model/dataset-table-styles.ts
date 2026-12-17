import type { SystemStyleObject } from "@langwatch/design-system/primitives";

/**
 * Cell/row styling shared by every dataset table surface, applied via
 * `css` on the scroll container — the source of truth for bare `<td>`/`<th>`
 * borders, padding and hover. Hosts layer column-width, sticky-header on top.
 */
export const datasetTableCss: SystemStyleObject = {
  "& th": {
    borderBottom: "1px solid var(--chakra-colors-border)",
    borderRight: "1px solid var(--chakra-colors-border-muted)",
    padding: "8px 12px",
    textAlign: "left",
    backgroundColor: "var(--chakra-colors-bg-panel)",
    textStyle: "label",
    position: "relative",
  },
  "& td": {
    borderBottom: "1px solid var(--chakra-colors-border-muted)",
    borderRight: "1px solid var(--chakra-colors-border-muted)",
    padding: "8px 12px",
    textStyle: "bodySm",
    verticalAlign: "top",
    "--cell-bg": "var(--chakra-colors-bg-panel)",
  },
  "& tr:hover td": {
    backgroundColor: "var(--chakra-colors-bg-subtle)",
    "--cell-bg": "var(--chakra-colors-bg-subtle)",
  },
  "& tr[data-selected='true'] td": {
    backgroundColor: "var(--chakra-colors-blue-subtle)",
    "--cell-bg": "var(--chakra-colors-blue-subtle)",
    borderColor: "var(--chakra-colors-blue-muted)",
  },
  // Clears the sticky header when the open row is scrolled into view.
  "& tr[aria-current='true']": { scrollMarginTop: "48px" },
  "& tr[aria-current='true'] td": {
    backgroundColor: "var(--chakra-colors-orange-subtle)",
    "--cell-bg": "var(--chakra-colors-orange-subtle)",
  },
  "& tr[aria-current='true'] td:first-of-type": {
    boxShadow: "inset 3px 0 0 var(--chakra-colors-orange-solid)",
  },
  // A row's open control floats over its last cell, so showing it never moves a column.
  "& [data-row-action]": {
    position: "absolute",
    top: "4px",
    right: "4px",
    zIndex: 6,
    borderRadius: "var(--chakra-radii-sm)",
    backgroundColor: "var(--cell-bg)",
    opacity: 0,
    transition: "opacity 0.1s ease",
  },
  "& tr:hover [data-row-action], & [data-row-action]:focus-within, & tr[aria-current='true'] [data-row-action]":
    { opacity: 1 },
  "& tr:has(+ tr[data-selected='true']) td": {
    borderBottomColor: "var(--chakra-colors-blue-muted)",
  },
};
