import { HStack, Text, VStack } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { JUDGE_ENGINE_MARK_KINDS, JudgeEngineMark } from "./judge-engine-mark.tsx";

const meta = {
  title: "Brand/Judge engine mark",
  parameters: {
    usage: {
      use: "Beside an evaluator's or an engine's name, to tell an LLM judge, a decision model, code and the other engines apart.",
      avoid: "Without a name beside it: the mark is hidden from screen readers.",
    },
  },
  component: JudgeEngineMark,
  tags: ["autodocs"],
  args: { kind: "llm_judge" },
} satisfies Meta<typeof JudgeEngineMark>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Dimmed: Story = { args: { dimmed: true } };

export const EveryEngine: Story = {
  render: () => (
    <VStack align="start" gap={2}>
      {JUDGE_ENGINE_MARK_KINDS.map((kind) => (
        <HStack key={kind} gap={2}>
          <JudgeEngineMark kind={kind} />
          <Text textStyle="sm">{kind}</Text>
        </HStack>
      ))}
    </VStack>
  ),
};
