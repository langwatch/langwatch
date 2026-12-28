import type { Meta, StoryObj } from "@storybook/react-vite";

import { ClaudeMark } from "./claude-mark.tsx";

const meta = {
  title: "Brand/Claude mark",
  parameters: {
    usage: {
      use: "Claude's mark beside a sign-in method named Claude: the sign-in rail's method button and settings' Connect menu (ADR-268).",
      avoid:
        "Recolouring it, or drawing a Claude-only button around it: Claude takes the rail's one method button.",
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
