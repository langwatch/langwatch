import { VStack } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { ClaudeButton } from "./claude-button.tsx";

const meta = {
  title: "Brand/Claude button",
  parameters: {
    usage: {
      use: "Sign in with Claude on the sign-in rail, and linking Claude in settings (ADR-268).",
      avoid:
        "Restyling it: Anthropic allows only its size and the light or dark variant to change.",
    },
  },
  component: ClaudeButton,
  tags: ["autodocs"],
  args: { label: "Continue with Claude", onClick: () => undefined },
} satisfies Meta<typeof ClaudeButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The 40px button at Anthropic's default size. */
export const Default: Story = {};

/** Full width on the sign-in rail, scaled to the rail's 44px. */
export const OnTheRail: Story = {
  render: (args) => (
    <VStack width="360px">
      <ClaudeButton {...args} width="100%" fontSize="15.4px" />
    </VStack>
  ),
};

/** Linking Claude to a signed-in account from settings. */
export const LinkYourAccount: Story = { args: { label: "Link your Claude account" } };

/** While the hand-off to Claude starts. */
export const Busy: Story = { args: { isBusy: true } };
