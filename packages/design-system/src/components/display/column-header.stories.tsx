import { Box, Stack, Text } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  ColumnFilterButton,
  ColumnHeader,
  ColumnSortButton,
  ColumnSortLabel,
} from "./column-header.tsx";
import { ColumnTypeIcon } from "./column-type-icon.tsx";

const meta = {
  title: "Data display/Column header",
  parameters: {
    usage: {
      use: "A table column header with its sort and filter buttons on the right edge, always visible.",
    },
  },
  component: ColumnHeader,
  tags: ["autodocs"],
  args: { children: null },
} satisfies Meta<typeof ColumnHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

const Header = ({
  direction,
  filtered,
}: {
  direction: "asc" | "desc" | undefined;
  filtered: boolean;
}) => (
  <Box width="280px" borderWidth="1px" borderColor="border" paddingX={3} paddingY={2}>
    <ColumnHeader
      controls={
        <>
          <ColumnSortButton direction={direction} label="Sort input" />
          <ColumnFilterButton active={filtered} label="Filter input" />
        </>
      }
    >
      <ColumnTypeIcon type="string" />
      <Text textStyle="label">input</Text>
    </ColumnHeader>
  </Box>
);

/** Unsorted and unfiltered, ascending, descending, and filtered. */
export const States: Story = {
  render: () => (
    <Stack gap="2">
      <Header direction={undefined} filtered={false} />
      <Header direction="asc" filtered={false} />
      <Header direction="desc" filtered={false} />
      <Header direction={undefined} filtered />
    </Stack>
  ),
};

const LabelHeader = ({
  direction,
  filtered,
  name = "input",
}: {
  direction: "asc" | "desc" | undefined;
  filtered: boolean;
  name?: string;
}) => (
  <Box width="280px" borderWidth="1px" borderColor="border" paddingX={3} paddingY={2}>
    <ColumnHeader controls={<ColumnFilterButton active={filtered} label={`Filter ${name}`} />}>
      <ColumnTypeIcon type="string" />
      <ColumnSortLabel direction={direction} label={`Sort ${name}`} onClick={() => undefined}>
        <Text textStyle="label" truncate>
          {name}
        </Text>
      </ColumnSortLabel>
    </ColumnHeader>
  </Box>
);

/** The name sorts when clicked: unsorted, ascending, descending, filtered and a long name. */
export const SortByName: Story = {
  render: () => (
    <Stack gap="2">
      <LabelHeader direction={undefined} filtered={false} />
      <LabelHeader direction="asc" filtered={false} />
      <LabelHeader direction="desc" filtered={false} />
      <LabelHeader direction={undefined} filtered />
      <LabelHeader
        direction="asc"
        filtered={false}
        name="a very long column name that does not fit the header"
      />
    </Stack>
  ),
};
