import { HStack } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { ProviderMark } from "./provider-mark.tsx";

const meta = {
  title: "Brand/Provider mark",
  parameters: {
    usage: {
      use: "Beside a sign-in provider's name: a sign-in button, the Connect menu in settings, a linked account row.",
      avoid:
        "Drawing a provider's logo by hand in a module, or guessing one: an unknown provider gets the neutral key.",
    },
  },
  component: ProviderMark,
  tags: ["autodocs"],
  args: { provider: "google" },
} satisfies Meta<typeof ProviderMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Google at the 16px a menu item uses. */
export const Default: Story = {};

/** Every provider the system holds a mark for, then one it does not. */
export const AllProviders: Story = {
  render: () => (
    <HStack gap="4">
      {["google", "github", "gitlab", "microsoft", "claude", "okta"].map((provider) => (
        <ProviderMark key={provider} provider={provider} />
      ))}
    </HStack>
  ),
};

/** At the 18px a sign-in button uses. */
export const SignInButton: Story = { args: { provider: "claude", size: 18 } };

/** A provider with no mark of its own wears the neutral key. */
export const UnknownProvider: Story = { args: { provider: "okta" } };
