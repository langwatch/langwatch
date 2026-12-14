import { Box } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { CodeTextarea, type CodeTextareaProps } from "./code-textarea.tsx";

/** Holds the text, so a story is editable like the real field. */
function Editable(props: CodeTextareaProps) {
  const [value, setValue] = useState(props.value);
  return <CodeTextarea {...props} value={value} onChange={setValue} />;
}

const PROMPT = `You are a strict grader.
Read the {{input}} and the agent's {{output}}.
Answer only "pass" or "fail".`;

const QUERY = `-- the spans this evaluation reads
SELECT span.input AS question
SELECT span.output AS answer
FROM trace
WHERE span.name = 'llm.call' AND span.model IS NOT NULL
LIMIT 1`;

const PYTHON = `def evaluate(question, answer):
    # passes when the answer mentions the question's topic
    if answer is None:
        return False
    return "refund" in answer.lower()`;

const LONG = `Summarise the conversation in {{conversation_history_with_every_turn}} for a support lead who reads it on a phone between meetings.
{{a_very_long_variable_name_that_has_to_wrap_somewhere_inside_the_box}}
short line`;

const meta = {
  title: "Inputs and forms/Code textarea",
  parameters: {
    usage: {
      use: "A short piece of code a person writes in a form: a prompt template, a query, a Python function. Line numbers, syntax colours and tinted lines over a plain textarea.",
      avoid:
        "Reading code without editing it: use Code preview. A long file or anything needing completion: use a full editor. Prose: use Textarea.",
    },
  },
  component: CodeTextarea,
  tags: ["autodocs"],
  args: { value: PROMPT, onChange: () => undefined, "aria-label": "Prompt" },
  render: (args) => (
    <Box maxWidth="520px">
      <Editable {...args} />
    </Box>
  ),
} satisfies Meta<typeof CodeTextarea>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Template variables read as chips; the text underneath stays plain and editable. */
export const TemplatePrompt: Story = { args: { language: "template" } };

/** The lines a query reads variables from are tinted. */
export const SqlWithTintedLines: Story = {
  args: {
    value: QUERY,
    language: "sql",
    "aria-label": "Query",
    lineTone: (line) => {
      if (/^\s*select\b/i.test(line)) return "orange";
      if (/^\s*where\b/i.test(line)) return "blue";
      return undefined;
    },
  },
};

export const Python: Story = {
  args: { value: PYTHON, language: "python", "aria-label": "Code", minLines: 6 },
};

export const PlaceholderEmpty: Story = {
  args: { value: "", language: "template", placeholder: "Write the prompt, e.g. Grade {{output}}" },
};

export const Invalid: Story = {
  args: { value: "SELEC span.input FROM trace", language: "sql", invalid: true },
};

export const Disabled: Story = { args: { language: "template", disabled: true } };

/** Long lines wrap in a narrow box; the number stays on the first row of its line. */
export const LongLinesNarrow: Story = {
  args: { language: "template", value: LONG },
  render: (args) => (
    <Box maxWidth="260px">
      <Editable {...args} />
    </Box>
  ),
};
