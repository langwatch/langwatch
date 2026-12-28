import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { Box } from "../../primitives.ts";
import {
  type AvailableSource,
  type FieldMapping,
  type Variable,
  VariablesSection,
} from "./index.ts";

const SOURCES: AvailableSource[] = [
  {
    id: "dataset-1",
    name: "Customer questions",
    type: "dataset",
    fields: [
      { name: "question", type: "str" },
      { name: "expected_answer", type: "str" },
      { name: "history", type: "chat_messages" },
    ],
  },
];

const VARIABLES: Variable[] = [
  { identifier: "question", type: "str" },
  { identifier: "context", type: "list[str]" },
];

function MappedVariables(props: {
  variables: Variable[];
  initialMappings?: Record<string, FieldMapping>;
  isMappingDisabled?: boolean;
  missing?: string[];
  width?: string;
  nameBadges?: boolean;
}) {
  const [mappings, setMappings] = useState(props.initialMappings ?? {});
  return (
    <Box width={props.width ?? "480px"}>
      <VariablesSection
        title="Input Variables"
        variables={props.variables}
        onChange={() => undefined}
        showMappings
        canAddRemove={false}
        availableSources={SOURCES}
        mappings={mappings}
        onMappingChange={(identifier, mapping) => {
          const { [identifier]: _previous, ...rest } = mappings;
          setMappings(mapping ? { ...rest, [identifier]: mapping } : rest);
        }}
        {...(props.isMappingDisabled ? { isMappingDisabled: true } : {})}
        {...(props.missing ? { missingMappingIds: new Set(props.missing) } : {})}
        {...(props.nameBadges ? { nameBadges: true } : {})}
      />
    </Box>
  );
}

const meta = {
  title: "Inputs and forms/Variable mapping",
  parameters: {
    usage: {
      use: "Mapping a prompt's or evaluator's variables to the fields that feed them.",
      avoid: "Arbitrary key and value editing: compose Input rows.",
    },
  },
  component: MappedVariables,
  tags: ["autodocs"],
  args: { variables: VARIABLES },
} satisfies Meta<typeof MappedVariables>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Unmapped: Story = {};

export const Mapped: Story = {
  args: {
    initialMappings: {
      question: { type: "source", sourceId: "dataset-1", path: ["question"] },
      context: { type: "value", value: "Our refund window is 30 days." },
    },
  },
};

export const MissingMapping: Story = { args: { missing: ["question"] } };

/** Names as variable badges, where the rows describe what a judge reads. */
export const NameBadges: Story = { args: { nameBadges: true } };

/** Without its heading, for a form that labels the list in its own column. */
export const WithoutTitle: Story = {
  render: () => (
    <Box width="480px">
      <VariablesSection
        variables={VARIABLES}
        onChange={() => undefined}
        canAddRemove={false}
        showTypes={false}
        nameBadges
        hideTitle
      />
    </Box>
  ),
};

export const Disabled: Story = { args: { isMappingDisabled: true } };

export const Empty: Story = { args: { variables: [] } };

export const LongNamesNarrow: Story = {
  args: {
    width: "280px",
    variables: [
      { identifier: "a_very_long_variable_name_that_keeps_going_and_going", type: "str" },
    ],
  },
};

/** The editable form a prompt or code evaluator shows: add, rename, retype, remove. */
export const Editable: Story = {
  render: () => {
    const [variables, setVariables] = useState<Variable[]>(VARIABLES);
    return (
      <Box width="480px">
        <VariablesSection variables={variables} onChange={setVariables} canAddRemove />
      </Box>
    );
  },
};
