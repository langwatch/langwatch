import { Button } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { DisabledReason } from "./disabled-reason.tsx";

const meta = {
  title: "Overlays/Disabled reason",
  parameters: {
    usage: {
      use: "Around a control that is off, to say why on hover and focus, with the button that puts it right.",
      avoid:
        "A control that works: use Tooltip. A reason every reader needs: write it beside the control.",
    },
  },
  component: DisabledReason,
  tags: ["autodocs"],
  args: {
    label: "Topic clustering",
    reason: "Topic clustering runs only at batch level.",
    fix: { label: "Switch to batch", onFix: () => undefined },
    children: (
      <Button variant="outline" disabled>
        Topic clustering
      </Button>
    ),
  },
  render: (args) => (
    <span style={{ display: "inline-block" }}>
      <DisabledReason {...args} />
    </span>
  ),
} satisfies Meta<typeof DisabledReason>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithFix: Story = {};

/** Where only somebody else can put it right. */
export const ReasonOnly: Story = {
  args: { fix: undefined, reason: "Checks do not run every minute on this installation." },
};
