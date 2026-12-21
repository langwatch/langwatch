import type { Meta, StoryObj } from "@storybook/react-vite";

import { ClaudeMark } from "./claude-mark.tsx";

const meta = {
  title: "Brand/Claude mark",
  parameters: {
    usage: {
      use: "Claude's mark beside a sign-in method named Claude, as in the methods list in settings (ADR-268).",
      avoid: "Recolouring it, or using it as a button: the Claude button carries the mark itself.",
    },
  },
  component: ClaudeMark,
  tags: ["autodocs"],
} satisfies Meta<typeof ClaudeMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Sized by the surrounding text. */
export const Default: Story = {};

/** At the 20px a sign-in method row uses. */
export const MethodRow: Story = { args: { size: "20px" } };
