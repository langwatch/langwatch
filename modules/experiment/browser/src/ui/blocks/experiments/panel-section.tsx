import { Card } from "@langwatch/design-system/card";
import { Box } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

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
