import { Card } from "@langwatch/design-system/card";
import { Box, Table } from "@langwatch/design-system/primitives";
import type { ComponentProps, ReactNode } from "react";

/**
 * The one table look inside an opened row: the list table's header (small, medium, muted,
 * sentence case) and quiet rules, flush to its card's inner edge. Every section uses it.
 * A table wider than the card scrolls on its own, so nothing else in the panel moves.
 */
export function PanelTable(props: ComponentProps<typeof Table.Root>) {
  return (
    <Box overflowX="auto">
      <Table.Root
        size="sm"
        variant="line"
        css={{
          "& th": {
            fontSize: "xs",
            fontWeight: "medium",
            color: "var(--chakra-colors-fg-muted)",
            whiteSpace: "nowrap",
            paddingY: "6px",
            verticalAlign: "bottom",
          },
          "& th, & td": { borderColor: "var(--chakra-colors-border-muted)" },
          "& td": { paddingY: "6px", textStyle: "bodySm" },
          "& th:first-of-type, & td:first-of-type": { paddingLeft: 0 },
          "& th:last-of-type, & td:last-of-type": { paddingRight: 0 },
          "& tbody tr:last-of-type td": { borderBottomWidth: 0 },
        }}
        {...props}
      />
    </Box>
  );
}

/** A section of an opened row: a titled card on the surface colour, apart from the row. */
export function PanelSection({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box paddingY={2}>
      <Card title={title} titleLevel={3} description={description} padding="sm">
        {children}
      </Card>
    </Box>
  );
}
