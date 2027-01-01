import { Box, Button, type ButtonProps } from "@langwatch/design-system/primitives";
import { ChevronDown } from "lucide-react";

/** "from Input" under a column's name: what fills it, opening the picker that changes it. */
export function SourceTrigger({
  source,
  missing,
  ...props
}: ButtonProps & {
  source: string | undefined;
  /** What it says when nothing fills the column. */
  missing: string;
}) {
  return (
    <Button
      variant="plain"
      size="xs"
      height="auto"
      minWidth={0}
      maxWidth="full"
      padding={0}
      gap={1}
      fontWeight="normal"
      justifyContent="flex-start"
      color={source === undefined ? "orange.fg" : "fg.muted"}
      {...props}
    >
      {source === undefined ? (
        missing
      ) : (
        <>
          from{" "}
          <Box as="span" fontWeight="medium" color="fg" truncate>
            {source}
          </Box>
        </>
      )}
      <ChevronDown size={12} aria-hidden />
    </Button>
  );
}
