import type { Meta, StoryObj } from "@storybook/react-vite";

import { ProviderIcon } from "../scope/provider-icons.tsx";
import { ModelPill } from "./model-pill.tsx";

const meta = {
  title: "Data display/Model pill",
  parameters: {
    usage: {
      use: "The model a row ran on, in a list or a table.",
      avoid: "Picking a model: use Provider model selector.",
    },
  },
  component: ModelPill,
  tags: ["autodocs"],
  args: {
    name: "gpt-5-mini",
    icon: <ProviderIcon model="openai/gpt-5-mini" size="compact" />,
  },
} satisfies Meta<typeof ModelPill>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const MoreModels: Story = { args: { more: 2 } };

export const Attention: Story = {
  args: { name: "my-own-model", icon: undefined, tone: "attention" },
};
