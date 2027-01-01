import { Box, Text } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import {
  StatementEditorTabs,
  type StatementCheck,
  type StatementEditorTabsProps,
} from "./statement-editor.tsx";

const STATEMENT = `SELECT TraceId, Input AS question, Output AS answer
FROM traces
WHERE Name = 'checkout'`;

const TABS = [
  { value: "plain", label: "Simple" },
  { value: "query", label: "Query" },
];

type Args = Omit<StatementEditorTabsProps, "query" | "panes" | "tabs"> & { statement: string };

/** Holds the statement, so a story is editable like the real editor. */
function Editable({ statement: initial, ...props }: Args) {
  const [statement, setStatement] = useState(initial);
  return (
    <StatementEditorTabs
      {...props}
      tabs={TABS}
      panes={{
        plain: (
          <Text textStyle="sm">Every trace named checkout, reading its input and output.</Text>
        ),
      }}
      query={{
        statement,
        onChange: setStatement,
        lineTone: (line) => (/^\s*select\b/i.test(line) ? "orange" : undefined),
        emptyHint: "Write a statement, such as SELECT TraceId FROM traces.",
      }}
    />
  );
}

const valid: StatementCheck = { status: "valid" };

const meta = {
  title: "Inputs and forms/Statement editor",
  parameters: {
    usage: {
      use: "One LangWatchQL statement edited two ways: panes that draw it in words, and a Query tab that edits the text. Shows where the parse stands on every tab.",
      avoid:
        "A query nobody needs to read in words: use Code textarea. A read-only statement: use Code preview.",
    },
  },
  component: Editable,
  tags: ["autodocs"],
  args: {
    statement: STATEMENT,
    check: valid,
    isEditableInWords: true,
    isBeyondWords: false,
    onRetry: () => undefined,
  },
  render: (args) => (
    <Box maxWidth="560px">
      <Editable {...args} />
    </Box>
  ),
} satisfies Meta<typeof Editable>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The parse has not answered yet, so the words wait. */
export const Checking: Story = {
  args: { check: { status: "checking" }, isEditableInWords: false },
};

/** Written in words but refused: still editable, the issue named, Query one click away. */
export const Invalid: Story = {
  args: {
    check: {
      status: "invalid",
      issues: [
        { code: "unknown_column", message: "There is no column Nmae.", at: { line: 3, column: 7 } },
      ],
    },
  },
};

/** The same refusal, as the Query tab shows it. */
export const InvalidQuery: Story = {
  args: { ...Invalid.args, tab: "query" },
};

/** The parse could not be asked; Retry asks again. */
export const Failed: Story = {
  args: { check: { status: "failed" }, isEditableInWords: false },
};

/** The statement holds more than the words can draw, on a tab that draws what they can. */
export const BeyondWords: Story = {
  args: { isEditableInWords: false, isBeyondWords: true },
};

export const Empty: Story = {
  args: { statement: "", check: { status: "empty" }, isEditableInWords: false, tab: "query" },
};

export const Narrow: Story = {
  args: { check: { status: "checking" }, isEditableInWords: false },
  render: (args) => (
    <Box maxWidth="320px">
      <Editable {...args} />
    </Box>
  ),
};
