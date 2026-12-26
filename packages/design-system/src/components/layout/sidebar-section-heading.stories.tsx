import { Box } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { SidebarSectionHeading } from "./sidebar-section-heading.tsx";

const meta = {
  title: "Chrome and app shell/Sidebar section heading",
  component: SidebarSectionHeading,
  parameters: {
    usage: {
      use: "The title over a group of sidebar entries; give it a link when the group has a whole page of its own.",
      avoid: "A second entry in the same sidebar that opens the page the heading already opens.",
    },
  },
  tags: ["autodocs"],
  decorators: [
    (Story) => (
      <Box width="14rem" background="bg.page">
        <Story />
      </Box>
    ),
  ],
  args: { label: "Dashboards" },
} satisfies Meta<typeof SidebarSectionHeading>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Plain: Story = {};

const link = {
  href: "#all-dashboards",
  description: "All dashboards",
  isActive: false,
  onNavigate: () => undefined,
};

export const AsALink: Story = { args: { link } };

export const AsTheOpenPage: Story = { args: { link: { ...link, isActive: true } } };
