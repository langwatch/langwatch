import type { Meta, StoryObj } from "@storybook/react-vite";

import { SupportEmailText } from "./support-email-text.tsx";

const meta = {
  title: "Foundations/Support email text",
  parameters: {
    usage: {
      use: "An error's description, which arrives as plain text and may name the support address.",
      avoid: "Copy written in the screen itself: put a Link there.",
    },
  },
  component: SupportEmailText,
  tags: ["autodocs"],
  args: { children: "Questions? Email support@langwatch.ai." },
} satisfies Meta<typeof SupportEmailText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const NoAddress: Story = { args: { children: "Check your connection, then try again." } };
