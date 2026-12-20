/**
 * A table column header: the column's name on the left, its sort and filter buttons on the right
 * edge of the cell, both always visible and coloured while they act on the table. The name itself
 * may sort (`ColumnSortLabel`), showing the direction beside it while it sorts.
 */
import { Box, chakra, HStack, IconButton, type IconButtonProps } from "@chakra-ui/react";
import { ListFilter } from "lucide-react";
import { forwardRef, type MouseEvent, type ReactNode } from "react";

export type SortDirection = "asc" | "desc";

/** Lines of changing length beside an arrow: down descending, up ascending, both ways unsorted. */
export const SortIcon = ({
  direction,
  size = 14,
}: {
  direction: SortDirection | undefined;
  size?: number;
}) => {
  const lines = direction === "asc" ? [5, 7, 9, 11] : [11, 9, 7, 5];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-direction={direction ?? "none"}
    >
      {lines.map((length, index) => (
        <path key={index} d={`M3 ${5 + index * 5}h${length}`} />
      ))}
      <path d="M19 4v16" />
      {direction !== "asc" && <path d="m15.5 16.5 3.5 3.5 3.5-3.5" />}
      {direction !== "desc" && <path d="m15.5 7.5 3.5-3.5 3.5 3.5" />}
    </svg>
  );
};

type HeaderButtonProps = Omit<IconButtonProps, "children" | "aria-label"> & {
  /** The accessible name, which also says what the button is doing now. */
  label: string;
};

/** The sort button of a column header, showing which way the column orders the rows. */
export const ColumnSortButton = forwardRef<
  HTMLButtonElement,
  HeaderButtonProps & { direction: SortDirection | undefined }
>(function ColumnSortButton({ direction, label, ...rest }, ref) {
  return (
    <IconButton
      ref={ref}
      size="2xs"
      variant="ghost"
      flexShrink={0}
      color={direction ? "blue.fg" : "fg.subtle"}
      aria-label={label}
      title={label}
      data-sorted={direction ?? undefined}
      {...rest}
    >
      <SortIcon direction={direction} size={14} />
    </IconButton>
  );
});

/** A column's name as a button that sorts by it; the sort icon shows beside it while it sorts. */
export const ColumnSortLabel = ({
  direction,
  label,
  onClick,
  children,
  "data-testid": testId,
}: {
  direction: SortDirection | undefined;
  /** The accessible name, which also says how the column sorts now. */
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  "data-testid"?: string;
}) => (
  <chakra.button
    type="button"
    display="inline-flex"
    alignItems="center"
    gap={1}
    minWidth={0}
    padding={0}
    background="none"
    border="none"
    color="inherit"
    cursor="pointer"
    textAlign="start"
    borderRadius="sm"
    _hover={{ color: "fg" }}
    _focusVisible={{ outline: "2px solid", outlineColor: "blue.focusRing" }}
    aria-label={label}
    title={label}
    data-sorted={direction ?? undefined}
    data-testid={testId}
    onClick={onClick}
  >
    {children}
    {direction && (
      <Box as="span" display="inline-flex" color="blue.fg" flexShrink={0}>
        <SortIcon direction={direction} size={14} />
      </Box>
    )}
  </chakra.button>
);

/** The filter button of a column header; usually a popover trigger, so it forwards its ref. */
export const ColumnFilterButton = forwardRef<
  HTMLButtonElement,
  HeaderButtonProps & { active: boolean }
>(function ColumnFilterButton({ active, label, ...rest }, ref) {
  return (
    <IconButton
      ref={ref}
      size="2xs"
      variant={active ? "subtle" : "ghost"}
      colorPalette={active ? "blue" : "gray"}
      flexShrink={0}
      color={active ? "blue.fg" : "fg.subtle"}
      aria-label={label}
      title={label}
      data-active={active ? "true" : undefined}
      {...rest}
    >
      <ListFilter size={14} />
    </IconButton>
  );
});

/** Lays a header out: what names the column on the left, `controls` pushed to the right edge. */
export const ColumnHeader = ({
  children,
  controls,
}: {
  children: ReactNode;
  controls?: ReactNode;
}) => (
  <HStack gap={1} width="full" minWidth={0}>
    <HStack gap={1} flex={1} minWidth={0}>
      {children}
    </HStack>
    {controls && (
      <Box display="inline-flex" alignItems="center" gap={0.5} flexShrink={0} marginLeft="auto">
        {controls}
      </Box>
    )}
  </HStack>
);
